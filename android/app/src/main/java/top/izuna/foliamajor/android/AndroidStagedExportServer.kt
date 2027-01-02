package top.izuna.foliamajor.android

import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.EOFException
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketException
import java.net.SocketTimeoutException
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.util.Locale
import java.util.concurrent.Executor
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

/**
 * Ephemeral single-use loopback (`127.0.0.1:0`) HTTP server for streaming raw binary export
 * payloads from the Capacitor WebView directly into `<cacheDir>/exports/pending/<sessionId>.bin`
 * in 64 KiB chunks without Base64 encoding or bridge JSON serialization.
 *
 * Kept free of Android framework dependencies so every protocol and security invariant is
 * unit-tested directly on the JVM.
 */
@Suppress("LongParameterList")
class AndroidStagedExportServer(
    private val cacheDir: File,
    val sessionId: String = AndroidFileExportHelper.generateExportId(16),
    val token: String = AndroidFileExportHelper.generateExportId(32),
    val maxBytes: Long = AndroidFileExportHelper.MAX_EXPORT_PAYLOAD_BYTES,
    private val sessionTimeoutMs: Long = DEFAULT_SESSION_TIMEOUT_MS,
    private val socketReadTimeoutMs: Int = DEFAULT_SOCKET_READ_TIMEOUT_MS,
    private val maxNonUploadConnections: Int = DEFAULT_MAX_NON_UPLOAD_CONNECTIONS,
    private val onSessionClosed: ((sessionId: String, completed: Boolean) -> Unit)? = null,
    private val logger: FoliaNativeLogger = FoliaNativeLogger.NOOP,
) : AutoCloseable {

    companion object {
        const val TOKEN_HEADER = "x-folia-export-token"
        const val DEFAULT_SESSION_TIMEOUT_MS = 60_000L
        const val DEFAULT_SOCKET_READ_TIMEOUT_MS = 15_000
        const val DEFAULT_MAX_NON_UPLOAD_CONNECTIONS = 32
        private const val MAX_HEADER_BYTES = 16 * 1024

        private val ALLOWED_LOCAL_ORIGIN_REGEX =
            Regex("""^(https?://(localhost|127\.0\.0\.1)(:\d{1,5})?|capacitor://localhost)$""", RegexOption.IGNORE_CASE)

        internal fun isAllowedOrigin(origin: String?): Boolean {
            if (origin == null) return true
            val trimmed = origin.trim()
            if (trimmed.isEmpty()) return false
            return ALLOWED_LOCAL_ORIGIN_REGEX.matches(trimmed)
        }
    }

    private val serverSocket: ServerSocket
    private val closed = AtomicBoolean(false)
    private val completed = AtomicBoolean(false)
    private val closeCallbackInvoked = AtomicBoolean(false)
    private val bytesWrittenRef = AtomicLong(-1L)

    val isClosed: Boolean
        get() = closed.get()

    val port: Int
        get() = serverSocket.localPort

    val uploadPath: String = "/upload/$sessionId"

    val uploadUrl: String
        get() = "http://127.0.0.1:$port$uploadPath"

    val stagedFile: File = AndroidFileExportHelper.pendingExportFile(cacheDir, sessionId)

    val isUploadComplete: Boolean
        get() = completed.get() && stagedFile.isFile

    val bytesWritten: Long
        get() = bytesWrittenRef.get()

    init {
        require(AndroidFileExportHelper.isValidExportId(sessionId)) { "Invalid staged export session ID" }
        AndroidFileExportHelper.pendingExportDir(cacheDir).mkdirs()
        serverSocket = ServerSocket(0, 4, InetAddress.getByName("127.0.0.1"))
    }

    /** Starts the single-use accept loop on [executor]. */
    fun start(executor: Executor) {
        executor.execute {
            runAcceptLoop()
        }
    }

    /** Closes the listening socket without deleting an already-committed staged file. */
    override fun close() {
        if (closed.compareAndSet(false, true)) {
            runCatching { serverSocket.close() }
                .onFailure { err ->
                    logger.debug("close", "Ignored error while closing staged export server socket", err)
                }
        }
    }

    /** Closes the server and deletes any partial or completed pending file for this session. */
    fun abort() {
        close()
        completed.set(false)
        AndroidFileExportHelper.deletePendingExportFile(cacheDir, sessionId)
    }

    private enum class ClientHandleResult {
        CONTINUE_LISTENING,
        FINISH_SESSION,
    }

    @Suppress("TooGenericExceptionCaught")
    private fun runAcceptLoop() {
        val deadlineMs = System.currentTimeMillis() + sessionTimeoutMs
        val nonUploadLimit = maxNonUploadConnections.coerceAtLeast(1)
        var nonUploadConnections = 0
        try {
            while (!closed.get()) {
                val remainingMs = deadlineMs - System.currentTimeMillis()
                if (remainingMs <= 0L) {
                    break
                }
                serverSocket.soTimeout = remainingMs.coerceAtMost(Int.MAX_VALUE.toLong()).toInt()
                val socket = try {
                    serverSocket.accept()
                } catch (err: SocketTimeoutException) {
                    logger.debug("acceptLoop", "Staged export server timed out waiting for client connection", err)
                    break
                } catch (err: SocketException) {
                    logger.debug("acceptLoop", "Staged export server socket closed while accepting connections", err)
                    break
                }

                val result = socket.use { client ->
                    client.soTimeout = socketReadTimeoutMs
                    handleClient(client)
                }
                if (result == ClientHandleResult.FINISH_SESSION) {
                    break
                }
                nonUploadConnections += 1
                if (nonUploadConnections >= nonUploadLimit) {
                    break
                }
            }
        } catch (err: Exception) {
            logger.warn("acceptLoop", "Staged export server accept loop terminated with error", err)
        } finally {
            close()
            val uploadCompleted = completed.get()
            if (!uploadCompleted) {
                AndroidFileExportHelper.deletePendingExportFile(cacheDir, sessionId)
            }
            notifySessionClosedOnce(uploadCompleted)
        }
    }

    private fun notifySessionClosedOnce(uploadCompleted: Boolean) {
        if (closeCallbackInvoked.compareAndSet(false, true)) {
            runCatching { onSessionClosed?.invoke(sessionId, uploadCompleted) }
                .onFailure { err ->
                    logger.warn("onSessionClosed", "Staged export session closed callback threw an exception", err)
                }
        }
    }

    /**
     * Handles a single HTTP connection.
     * Returns [ClientHandleResult.CONTINUE_LISTENING] for empty EOF connections, valid CORS
     * `OPTIONS` preflights, and unauthenticated/malformed/disallowed requests (400/403/404/405)
     * so browser preconnects or stray local probes cannot kill an active export session.
     * Returns [ClientHandleResult.FINISH_SESSION] only after handling an authenticated `PUT`.
     */
    @Suppress("TooGenericExceptionCaught", "LongMethod", "CyclomaticComplexMethod", "ReturnCount")
    private fun handleClient(socket: Socket): ClientHandleResult {
        val input = BufferedInputStream(socket.getInputStream(), AndroidFileExportHelper.STREAM_CHUNK_BYTES)
        val output = socket.getOutputStream()

        val head = try {
            readHttpRequestHead(input)
        } catch (err: Exception) {
            logger.warn("readRequestHead", "Failed to parse staged export HTTP request head", err)
            writeJsonResponse(output, 400, "Bad Request", null, """{"error":"invalid-request","message":"Malformed HTTP request"}""")
            return ClientHandleResult.CONTINUE_LISTENING
        } ?: return ClientHandleResult.CONTINUE_LISTENING

        val origin = head.headers["origin"]
        if (!isAllowedOrigin(origin)) {
            writeJsonResponse(output, 403, "Forbidden", null, """{"error":"forbidden-origin","message":"Disallowed export origin"}""")
            return ClientHandleResult.CONTINUE_LISTENING
        }

        if (head.path != uploadPath) {
            writeJsonResponse(output, 404, "Not Found", origin, """{"error":"not-found","message":"Unknown upload session"}""")
            return ClientHandleResult.CONTINUE_LISTENING
        }

        if (head.method.equals("OPTIONS", ignoreCase = true)) {
            writePreflightResponse(output, origin)
            return ClientHandleResult.CONTINUE_LISTENING
        }

        if (!head.method.equals("PUT", ignoreCase = true)) {
            writeJsonResponse(output, 405, "Method Not Allowed", origin, """{"error":"method-not-allowed","message":"Only PUT is supported"}""")
            return ClientHandleResult.CONTINUE_LISTENING
        }

        val providedToken = head.headers[TOKEN_HEADER].orEmpty()
        if (!constantTimeEquals(token, providedToken)) {
            writeJsonResponse(output, 403, "Forbidden", origin, """{"error":"invalid-token","message":"Invalid export upload token"}""")
            return ClientHandleResult.CONTINUE_LISTENING
        }

        val transferEncoding = head.headers["transfer-encoding"]?.lowercase(Locale.US).orEmpty()
        val isChunked = transferEncoding.contains("chunked")
        val contentLengthHeader = head.headers["content-length"]
        val contentLength = if (!isChunked && contentLengthHeader != null) {
            contentLengthHeader.toLongOrNull()
        } else {
            null
        }

        if (!isChunked && contentLengthHeader != null && (contentLength == null || contentLength < 0L)) {
            writeJsonResponse(output, 400, "Bad Request", origin, """{"error":"invalid-payload","message":"Invalid Content-Length header"}""")
            return ClientHandleResult.FINISH_SESSION
        }
        if (contentLength != null && contentLength > maxBytes) {
            writeJsonResponse(
                output,
                413,
                "Payload Too Large",
                origin,
                """{"error":"payload-too-large","message":"Export file exceeds the ${maxBytes / (1024 * 1024)} MiB Android limit"}""",
            )
            return ClientHandleResult.FINISH_SESSION
        }

        if (head.headers["expect"]?.equals("100-continue", ignoreCase = true) == true) {
            output.write("HTTP/1.1 100 Continue\r\n\r\n".toByteArray(StandardCharsets.US_ASCII))
            output.flush()
        }

        val tempFile = AndroidFileExportHelper.pendingExportTempFile(cacheDir, sessionId)
        try {
            val totalWritten = tempFile.outputStream().use { fileOut ->
                when {
                    isChunked -> streamChunkedBody(input, fileOut, maxBytes)
                    contentLength != null -> streamFixedLengthBody(input, fileOut, contentLength, maxBytes)
                    else -> AndroidFileExportHelper.copyStreamWithLimit(input, fileOut, maxBytes)
                }
            }
            AndroidFileExportHelper.atomicReplaceFile(tempFile, stagedFile)
            bytesWrittenRef.set(totalWritten)
            completed.set(true)
            writeJsonResponse(output, 200, "OK", origin, """{"ok":true,"bytesWritten":$totalWritten}""")
        } catch (err: AndroidFileExportHelper.PayloadTooLargeException) {
            logger.warn("streamUpload", "Staged export payload exceeded maximum allowed size", err)
            tempFile.delete()
            writeJsonResponse(
                output,
                413,
                "Payload Too Large",
                origin,
                """{"error":"payload-too-large","message":"Export file exceeds the ${maxBytes / (1024 * 1024)} MiB Android limit"}""",
            )
        } catch (err: Exception) {
            logger.warn("streamUpload", "Failed to stream staged export payload to disk", err)
            tempFile.delete()
            writeJsonResponse(output, 500, "Internal Server Error", origin, """{"error":"write-failed","message":"Failed to stream staged export"}""")
        }
        return ClientHandleResult.FINISH_SESSION
    }

    private data class HttpRequestHead(
        val method: String,
        val path: String,
        val headers: Map<String, String>,
    )

    private fun readHttpRequestHead(input: InputStream): HttpRequestHead? {
        val requestLine = readAsciiLine(input, MAX_HEADER_BYTES) ?: return null
        if (requestLine.isEmpty()) return null
        val parts = requestLine.split(' ')
        if (parts.size < 2) {
            throw IOException("Invalid HTTP request line")
        }
        val method = parts[0].trim()
        val rawPath = parts[1].trim().substringBefore('?')
        val headers = LinkedHashMap<String, String>()
        var totalHeaderBytes = requestLine.length + 2
        while (true) {
            val line = readAsciiLine(input, MAX_HEADER_BYTES - totalHeaderBytes) ?: break
            totalHeaderBytes += line.length + 2
            if (totalHeaderBytes > MAX_HEADER_BYTES) {
                throw IOException("HTTP headers exceed maximum size")
            }
            if (line.isEmpty()) break
            val colonIdx = line.indexOf(':')
            if (colonIdx > 0) {
                val key = line.substring(0, colonIdx).trim().lowercase(Locale.US)
                val value = line.substring(colonIdx + 1).trim()
                headers[key] = value
            }
        }
        return HttpRequestHead(method, rawPath, headers)
    }

    private fun readAsciiLine(input: InputStream, maxLength: Int): String? {
        val out = ByteArrayOutputStream()
        var prevCr = false
        while (true) {
            val b = input.read()
            if (b == -1) {
                return if (out.size() == 0) null else out.toString(StandardCharsets.US_ASCII.name())
            }
            if (b == '\n'.code) {
                val bytes = out.toByteArray()
                val len = if (prevCr && bytes.isNotEmpty()) bytes.size - 1 else bytes.size
                return String(bytes, 0, len, StandardCharsets.US_ASCII)
            }
            if (out.size() >= maxLength) {
                throw IOException("HTTP header line too long")
            }
            out.write(b)
            prevCr = (b == '\r'.code)
        }
    }

    private fun streamFixedLengthBody(
        input: InputStream,
        output: OutputStream,
        contentLength: Long,
        maxBytes: Long,
    ): Long {
        if (contentLength > maxBytes) {
            throw AndroidFileExportHelper.PayloadTooLargeException(contentLength, maxBytes)
        }
        val buffer = ByteArray(AndroidFileExportHelper.STREAM_CHUNK_BYTES)
        var remaining = contentLength
        var written = 0L
        while (remaining > 0L) {
            val toRead = minOf(buffer.size.toLong(), remaining).toInt()
            val read = input.read(buffer, 0, toRead)
            if (read < 0) {
                throw EOFException("Unexpected EOF while reading staged export body")
            }
            output.write(buffer, 0, read)
            remaining -= read.toLong()
            written += read.toLong()
        }
        output.flush()
        return written
    }

    private fun streamChunkedBody(
        input: InputStream,
        output: OutputStream,
        maxBytes: Long,
    ): Long {
        val buffer = ByteArray(AndroidFileExportHelper.STREAM_CHUNK_BYTES)
        var total = 0L
        while (true) {
            val sizeLine = readAsciiLine(input, 256)
                ?: throw EOFException("Unexpected EOF in chunked body")
            val chunkSize = sizeLine.substringBefore(';').trim().toLongOrNull(16)
                ?: throw IOException("Invalid chunk size: $sizeLine")
            if (chunkSize < 0L) {
                throw IOException("Negative chunk size")
            }
            if (chunkSize == 0L) {
                // Consume trailing headers until blank line.
                while (true) {
                    val trailer = readAsciiLine(input, 1024) ?: break
                    if (trailer.isEmpty()) break
                }
                break
            }
            val remainingAllowance = maxBytes - total
            if (chunkSize > remainingAllowance) {
                val reportedActual = if (chunkSize > Long.MAX_VALUE - total) Long.MAX_VALUE else total + chunkSize
                throw AndroidFileExportHelper.PayloadTooLargeException(reportedActual, maxBytes)
            }
            var remaining = chunkSize
            while (remaining > 0L) {
                val toRead = minOf(buffer.size.toLong(), remaining).toInt()
                val read = input.read(buffer, 0, toRead)
                if (read < 0) {
                    throw EOFException("Unexpected EOF inside chunk")
                }
                if (read.toLong() > maxBytes - total) {
                    throw AndroidFileExportHelper.PayloadTooLargeException(Long.MAX_VALUE, maxBytes)
                }
                output.write(buffer, 0, read)
                remaining -= read.toLong()
                total += read.toLong()
            }
            // Consume CRLF after chunk payload.
            val cr = input.read()
            val lf = if (cr == '\r'.code) input.read() else cr
            if (lf != '\n'.code) {
                throw IOException("Missing CRLF after chunk data")
            }
        }
        output.flush()
        return total
    }

    private fun writePreflightResponse(output: OutputStream, origin: String?) {
        val headers = StringBuilder()
        headers.append("HTTP/1.1 204 No Content\r\n")
        if (!origin.isNullOrBlank()) {
            headers.append("Access-Control-Allow-Origin: ").append(origin.trim()).append("\r\n")
            headers.append("Vary: Origin\r\n")
        }
        headers.append("Access-Control-Allow-Methods: PUT, OPTIONS\r\n")
        headers.append("Access-Control-Allow-Headers: Content-Type, X-Folia-Export-Token\r\n")
        headers.append("Access-Control-Allow-Private-Network: true\r\n")
        headers.append("Access-Control-Max-Age: 60\r\n")
        headers.append("Content-Length: 0\r\n")
        headers.append("Connection: close\r\n\r\n")
        runCatching {
            output.write(headers.toString().toByteArray(StandardCharsets.US_ASCII))
            output.flush()
        }.onFailure { err ->
            logger.debug("writePreflightResponse", "Failed to write CORS preflight response", err)
        }
    }

    private fun writeJsonResponse(
        output: OutputStream,
        statusCode: Int,
        statusText: String,
        origin: String?,
        jsonBody: String,
    ) {
        val bodyBytes = jsonBody.toByteArray(StandardCharsets.UTF_8)
        val headers = StringBuilder()
        headers.append("HTTP/1.1 ").append(statusCode).append(' ').append(statusText).append("\r\n")
        headers.append("Content-Type: application/json; charset=utf-8\r\n")
        if (!origin.isNullOrBlank()) {
            headers.append("Access-Control-Allow-Origin: ").append(origin.trim()).append("\r\n")
            headers.append("Vary: Origin\r\n")
            headers.append("Access-Control-Allow-Private-Network: true\r\n")
        }
        headers.append("Content-Length: ").append(bodyBytes.size).append("\r\n")
        headers.append("Connection: close\r\n\r\n")
        runCatching {
            output.write(headers.toString().toByteArray(StandardCharsets.US_ASCII))
            output.write(bodyBytes)
            output.flush()
        }.onFailure { err ->
            logger.debug("writeJsonResponse", "Failed to write HTTP JSON response", err)
        }
    }

    private fun constantTimeEquals(expected: String, actual: String): Boolean =
        MessageDigest.isEqual(
            expected.toByteArray(StandardCharsets.UTF_8),
            actual.toByteArray(StandardCharsets.UTF_8),
        )
}
