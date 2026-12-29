package top.izuna.foliamajor.android

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.Socket
import java.net.URL
import java.nio.charset.StandardCharsets
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

class AndroidStagedExportServerTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    @Test
    fun streamsMultiChunkBinaryPayloadWithCorsPreflightAndClosesSingleUseSocket() {
        val cacheDir = tempFolder.newFolder("cache")
        val executor = Executors.newSingleThreadExecutor()
        val server = AndroidStagedExportServer(cacheDir = cacheDir)
        try {
            assertTrue(server.uploadUrl.startsWith("http://127.0.0.1:"))
            server.start(executor)

            // 1. CORS OPTIONS preflight from Capacitor WebView origin (https://localhost)
            // Use a raw Socket because JVM HttpURLConnection strips restricted Origin headers.
            Socket("127.0.0.1", server.port).use { socket ->
                val req = buildString {
                    append("OPTIONS ${server.uploadPath} HTTP/1.1\r\n")
                    append("Host: 127.0.0.1:${server.port}\r\n")
                    append("Origin: https://localhost\r\n")
                    append("Access-Control-Request-Method: PUT\r\n")
                    append("Access-Control-Request-Headers: content-type,x-folia-export-token\r\n")
                    append("\r\n")
                }
                socket.getOutputStream().write(req.toByteArray(StandardCharsets.US_ASCII))
                socket.getOutputStream().flush()
                val response = socket.getInputStream().bufferedReader(StandardCharsets.UTF_8).readText()
                assertTrue("Expected 204 No Content, got: $response", response.startsWith("HTTP/1.1 204"))
                assertTrue("Expected Access-Control-Allow-Origin header", response.contains("Access-Control-Allow-Origin: https://localhost"))
                assertTrue("Expected Access-Control-Allow-Private-Network header", response.contains("Access-Control-Allow-Private-Network: true"))
            }

            // 2. Streaming PUT of 180 KiB binary payload (> 64 KiB buffer)
            val payload = ByteArray(180_000) { idx -> ((idx * 37) and 0xff).toByte() }
            val putConn = (URL(server.uploadUrl).openConnection() as HttpURLConnection).apply {
                requestMethod = "PUT"
                doOutput = true
                setFixedLengthStreamingMode(payload.size)
                setRequestProperty("Origin", "https://localhost")
                setRequestProperty("Content-Type", "application/octet-stream")
                setRequestProperty("X-Folia-Export-Token", server.token)
            }
            putConn.outputStream.use { out ->
                out.write(payload)
                out.flush()
            }
            assertEquals(200, putConn.responseCode)
            val responseBody = putConn.inputStream.bufferedReader(StandardCharsets.UTF_8).readText()
            assertTrue(responseBody.contains("\"ok\":true"))
            assertTrue(responseBody.contains("\"bytesWritten\":${payload.size}"))
            putConn.disconnect()

            assertTrue(server.isUploadComplete)
            assertEquals(payload.size.toLong(), server.bytesWritten)
            assertTrue(server.stagedFile.isFile)
            assertArrayEquals(payload, server.stagedFile.readBytes())
            assertFalse(AndroidFileExportHelper.pendingExportTempFile(cacheDir, server.sessionId).exists())
        } finally {
            server.abort()
            executor.shutdownNow()
        }
    }

    @Test
    fun supportsChunkedTransferEncodingUpload() {
        val cacheDir = tempFolder.newFolder("cache-chunked")
        val executor = Executors.newSingleThreadExecutor()
        val server = AndroidStagedExportServer(cacheDir = cacheDir)
        try {
            server.start(executor)
            val payload = ByteArray(90_000) { idx -> (idx % 251).toByte() }
            val conn = (URL(server.uploadUrl).openConnection() as HttpURLConnection).apply {
                requestMethod = "PUT"
                doOutput = true
                setChunkedStreamingMode(8192)
                setRequestProperty("Origin", "https://localhost")
                setRequestProperty("X-Folia-Export-Token", server.token)
            }
            conn.outputStream.use { out ->
                out.write(payload)
                out.flush()
            }
            assertEquals(200, conn.responseCode)
            conn.disconnect()

            assertTrue(server.isUploadComplete)
            assertArrayEquals(payload, server.stagedFile.readBytes())
        } finally {
            server.abort()
            executor.shutdownNow()
        }
    }

    @Test
    fun rejectsInvalidTokenAndCleansUpTempFiles() {
        val cacheDir = tempFolder.newFolder("cache-token")
        val executor = Executors.newSingleThreadExecutor()
        val server = AndroidStagedExportServer(cacheDir = cacheDir)
        try {
            server.start(executor)
            val conn = (URL(server.uploadUrl).openConnection() as HttpURLConnection).apply {
                requestMethod = "PUT"
                doOutput = true
                setRequestProperty("Origin", "https://localhost")
                setRequestProperty("X-Folia-Export-Token", "wrong-token")
            }
            conn.outputStream.use { it.write("secret".toByteArray(StandardCharsets.UTF_8)) }
            assertEquals(403, conn.responseCode)
            conn.disconnect()

            assertFalse(server.isUploadComplete)
            assertFalse(server.stagedFile.exists())
        } finally {
            server.abort()
            executor.shutdownNow()
        }
    }

    @Test
    fun rejectsDisallowedOriginHeader() {
        val cacheDir = tempFolder.newFolder("cache-origin")
        val executor = Executors.newSingleThreadExecutor()
        val server = AndroidStagedExportServer(cacheDir = cacheDir)
        try {
            server.start(executor)
            Socket("127.0.0.1", server.port).use { socket ->
                val req = buildString {
                    append("PUT ${server.uploadPath} HTTP/1.1\r\n")
                    append("Host: 127.0.0.1:${server.port}\r\n")
                    append("Origin: https://evil.example\r\n")
                    append("X-Folia-Export-Token: ${server.token}\r\n")
                    append("Content-Length: 4\r\n")
                    append("\r\n")
                    append("test")
                }
                socket.getOutputStream().write(req.toByteArray(StandardCharsets.US_ASCII))
                socket.getOutputStream().flush()
                val response = socket.getInputStream().bufferedReader(StandardCharsets.UTF_8).readText()
                assertTrue("Expected 403 Forbidden response, got: $response", response.startsWith("HTTP/1.1 403"))
            }
            assertFalse(server.stagedFile.exists())
        } finally {
            server.abort()
            executor.shutdownNow()
        }
    }

    @Test
    fun abortsOversizedChunkedStreamMidFlightWith413AndDeletesPartialFile() {
        val cacheDir = tempFolder.newFolder("cache-oversized")
        val executor = Executors.newSingleThreadExecutor()
        val maxBytes = 1024L
        val server = AndroidStagedExportServer(cacheDir = cacheDir, maxBytes = maxBytes)
        try {
            server.start(executor)
            Socket("127.0.0.1", server.port).use { socket ->
                val out = socket.getOutputStream()
                val headers = buildString {
                    append("PUT ${server.uploadPath} HTTP/1.1\r\n")
                    append("Host: 127.0.0.1:${server.port}\r\n")
                    append("Origin: https://localhost\r\n")
                    append("X-Folia-Export-Token: ${server.token}\r\n")
                    append("Transfer-Encoding: chunked\r\n")
                    append("\r\n")
                }
                out.write(headers.toByteArray(StandardCharsets.US_ASCII))
                // Send 800 bytes (within limit) then 500 bytes (exceeds 1024 limit)
                val chunk1 = ByteArray(800) { 0x41 }
                val chunk2 = ByteArray(500) { 0x42 }
                val body = ByteArrayOutputStream().apply {
                    write("320\r\n".toByteArray(StandardCharsets.US_ASCII))
                    write(chunk1)
                    write("\r\n".toByteArray(StandardCharsets.US_ASCII))
                    write("1f4\r\n".toByteArray(StandardCharsets.US_ASCII))
                    write(chunk2)
                    write("\r\n0\r\n\r\n".toByteArray(StandardCharsets.US_ASCII))
                }.toByteArray()
                runCatching {
                    out.write(body)
                    out.flush()
                }
                val response = socket.getInputStream().bufferedReader(StandardCharsets.UTF_8).readText()
                assertTrue("Expected 413 Payload Too Large, got: $response", response.startsWith("HTTP/1.1 413"))
                assertTrue(response.contains("payload-too-large"))
            }
            assertFalse(server.isUploadComplete)
            assertFalse(server.stagedFile.exists())
            assertFalse(AndroidFileExportHelper.pendingExportTempFile(cacheDir, server.sessionId).exists())
        } finally {
            server.abort()
            executor.shutdownNow()
        }
    }

    @Test
    fun invokesOnSessionClosedWithCompletedFalseOnTimeout() {
        val cacheDir = tempFolder.newFolder("cache-timeout")
        val executor = Executors.newSingleThreadExecutor()
        val latch = CountDownLatch(1)
        val callbackCount = AtomicInteger(0)
        val closedId = AtomicReference<String?>()
        val closedCompleted = AtomicBoolean(true)
        val server = AndroidStagedExportServer(
            cacheDir = cacheDir,
            sessionTimeoutMs = 80L,
            onSessionClosed = { id, completed ->
                callbackCount.incrementAndGet()
                closedId.set(id)
                closedCompleted.set(completed)
                latch.countDown()
            },
        )
        try {
            assertFalse(server.isClosed)
            server.start(executor)
            assertTrue("Expected timeout close callback", latch.await(5, TimeUnit.SECONDS))
            assertTrue(server.isClosed)
            assertFalse(server.isUploadComplete)
            assertEquals(1, callbackCount.get())
            assertEquals(server.sessionId, closedId.get())
            assertFalse(closedCompleted.get())
        } finally {
            server.abort()
            executor.shutdownNow()
        }
    }

    @Test
    fun invokesOnSessionClosedWithCompletedFalseOnFailedUploadAndIsolatesCallbackException() {
        val cacheDir = tempFolder.newFolder("cache-failed-cb")
        val executor = Executors.newSingleThreadExecutor()
        val latch = CountDownLatch(1)
        val closedCompleted = AtomicBoolean(true)
        val server = AndroidStagedExportServer(
            cacheDir = cacheDir,
            maxBytes = 4L,
            onSessionClosed = { _, completed ->
                closedCompleted.set(completed)
                latch.countDown()
                throw IllegalStateException("Simulated callback failure")
            },
        )
        try {
            server.start(executor)
            val oversized = "too-large-payload".toByteArray(StandardCharsets.UTF_8)
            val conn = (URL(server.uploadUrl).openConnection() as HttpURLConnection).apply {
                requestMethod = "PUT"
                doOutput = true
                setFixedLengthStreamingMode(oversized.size)
                setRequestProperty("Origin", "https://localhost")
                setRequestProperty("X-Folia-Export-Token", server.token)
            }
            runCatching { conn.outputStream.use { it.write(oversized) } }
            assertEquals(413, conn.responseCode)
            conn.disconnect()

            assertTrue("Expected failed-upload close callback", latch.await(5, TimeUnit.SECONDS))
            assertTrue(server.isClosed)
            assertFalse(server.isUploadComplete)
            assertFalse(closedCompleted.get())
            assertFalse(server.stagedFile.exists())
        } finally {
            server.abort()
            executor.shutdownNow()
        }
    }

    @Test
    fun invokesOnSessionClosedWithCompletedTrueAfterSuccessfulUpload() {
        val cacheDir = tempFolder.newFolder("cache-success-cb")
        val executor = Executors.newSingleThreadExecutor()
        val latch = CountDownLatch(1)
        val callbackCount = AtomicInteger(0)
        val closedId = AtomicReference<String?>()
        val closedCompleted = AtomicBoolean(false)
        val server = AndroidStagedExportServer(
            cacheDir = cacheDir,
            onSessionClosed = { id, completed ->
                callbackCount.incrementAndGet()
                closedId.set(id)
                closedCompleted.set(completed)
                latch.countDown()
            },
        )
        try {
            server.start(executor)
            val payload = "staged-export-ok".toByteArray(StandardCharsets.UTF_8)
            val conn = (URL(server.uploadUrl).openConnection() as HttpURLConnection).apply {
                requestMethod = "PUT"
                doOutput = true
                setFixedLengthStreamingMode(payload.size)
                setRequestProperty("Origin", "https://localhost")
                setRequestProperty("X-Folia-Export-Token", server.token)
            }
            conn.outputStream.use { it.write(payload) }
            assertEquals(200, conn.responseCode)
            conn.disconnect()

            assertTrue("Expected completion close callback", latch.await(5, TimeUnit.SECONDS))
            assertTrue(server.isClosed)
            assertTrue(server.isUploadComplete)
            assertEquals(1, callbackCount.get())
            assertEquals(server.sessionId, closedId.get())
            assertTrue(closedCompleted.get())
            assertTrue(server.stagedFile.isFile)
        } finally {
            server.abort()
            executor.shutdownNow()
        }
    }

    @Test
    fun continuesListeningAfterEmptyEofAndInvalidProbesBeforeValidPutUpload() {
        val cacheDir = tempFolder.newFolder("cache-resilience")
        val executor = Executors.newSingleThreadExecutor()
        val latch = CountDownLatch(1)
        val closedCompleted = AtomicBoolean(false)
        val server = AndroidStagedExportServer(
            cacheDir = cacheDir,
            onSessionClosed = { _, completed ->
                closedCompleted.set(completed)
                latch.countDown()
            },
        )
        try {
            server.start(executor)

            // 1. Multiple empty TCP preconnects that immediately close (EOF).
            repeat(3) {
                Socket("127.0.0.1", server.port).close()
            }

            // 2. Malformed HTTP request -> 400
            Socket("127.0.0.1", server.port).use { socket ->
                socket.getOutputStream().write("INVALID\r\n\r\n".toByteArray(StandardCharsets.US_ASCII))
                socket.getOutputStream().flush()
                val response = socket.getInputStream().bufferedReader(StandardCharsets.UTF_8).readText()
                assertTrue("Expected 400 Bad Request, got: $response", response.startsWith("HTTP/1.1 400"))
            }

            // 3. Unknown path GET -> 404
            Socket("127.0.0.1", server.port).use { socket ->
                val req = "GET /unknown HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\nOrigin: https://localhost\r\n\r\n"
                socket.getOutputStream().write(req.toByteArray(StandardCharsets.US_ASCII))
                socket.getOutputStream().flush()
                val response = socket.getInputStream().bufferedReader(StandardCharsets.UTF_8).readText()
                assertTrue("Expected 404 Not Found, got: $response", response.startsWith("HTTP/1.1 404"))
            }

            // 4. Wrong method GET on uploadPath -> 405
            Socket("127.0.0.1", server.port).use { socket ->
                val req = "GET ${server.uploadPath} HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\nOrigin: https://localhost\r\n\r\n"
                socket.getOutputStream().write(req.toByteArray(StandardCharsets.US_ASCII))
                socket.getOutputStream().flush()
                val response = socket.getInputStream().bufferedReader(StandardCharsets.UTF_8).readText()
                assertTrue("Expected 405 Method Not Allowed, got: $response", response.startsWith("HTTP/1.1 405"))
            }

            // 5. Disallowed origin -> 403
            Socket("127.0.0.1", server.port).use { socket ->
                val req = "PUT ${server.uploadPath} HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\nOrigin: https://evil.example\r\nX-Folia-Export-Token: ${server.token}\r\nContent-Length: 0\r\n\r\n"
                socket.getOutputStream().write(req.toByteArray(StandardCharsets.US_ASCII))
                socket.getOutputStream().flush()
                val response = socket.getInputStream().bufferedReader(StandardCharsets.UTF_8).readText()
                assertTrue("Expected 403 Forbidden origin, got: $response", response.startsWith("HTTP/1.1 403"))
            }

            // 6. Wrong token -> 403
            Socket("127.0.0.1", server.port).use { socket ->
                val req = "PUT ${server.uploadPath} HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\nOrigin: https://localhost\r\nX-Folia-Export-Token: wrong-token\r\nContent-Length: 0\r\n\r\n"
                socket.getOutputStream().write(req.toByteArray(StandardCharsets.US_ASCII))
                socket.getOutputStream().flush()
                val response = socket.getInputStream().bufferedReader(StandardCharsets.UTF_8).readText()
                assertTrue("Expected 403 Invalid token, got: $response", response.startsWith("HTTP/1.1 403"))
            }

            // 7. Valid OPTIONS preflight -> 204
            Socket("127.0.0.1", server.port).use { socket ->
                val req = "OPTIONS ${server.uploadPath} HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\nOrigin: https://localhost\r\n\r\n"
                socket.getOutputStream().write(req.toByteArray(StandardCharsets.US_ASCII))
                socket.getOutputStream().flush()
                val response = socket.getInputStream().bufferedReader(StandardCharsets.UTF_8).readText()
                assertTrue("Expected 204 No Content, got: $response", response.startsWith("HTTP/1.1 204"))
            }

            // 8. Valid authenticated PUT must still succeed!
            val payload = "resilient-staged-upload".toByteArray(StandardCharsets.UTF_8)
            val conn = (URL(server.uploadUrl).openConnection() as HttpURLConnection).apply {
                requestMethod = "PUT"
                doOutput = true
                setFixedLengthStreamingMode(payload.size)
                setRequestProperty("Origin", "https://localhost")
                setRequestProperty("X-Folia-Export-Token", server.token)
            }
            conn.outputStream.use { it.write(payload) }
            assertEquals(200, conn.responseCode)
            conn.disconnect()

            assertTrue("Expected completion close callback", latch.await(5, TimeUnit.SECONDS))
            assertTrue(closedCompleted.get())
            assertTrue(server.isUploadComplete)
            assertArrayEquals(payload, server.stagedFile.readBytes())
        } finally {
            server.abort()
            executor.shutdownNow()
        }
    }

    @Test
    fun closesSessionWhenNonUploadConnectionsReachProtectionLimit() {
        val cacheDir = tempFolder.newFolder("cache-non-upload-limit")
        val executor = Executors.newSingleThreadExecutor()
        val latch = CountDownLatch(1)
        val closedId = AtomicReference<String?>()
        val closedCompleted = AtomicBoolean(true)
        val server = AndroidStagedExportServer(
            cacheDir = cacheDir,
            maxNonUploadConnections = 4,
            onSessionClosed = { id, completed ->
                closedId.set(id)
                closedCompleted.set(completed)
                latch.countDown()
            },
        )
        try {
            server.start(executor)
            repeat(4) {
                Socket("127.0.0.1", server.port).close()
            }
            assertTrue("Expected session close when non-upload connection limit reached", latch.await(5, TimeUnit.SECONDS))
            assertTrue(server.isClosed)
            assertFalse(server.isUploadComplete)
            assertEquals(server.sessionId, closedId.get())
            assertFalse(closedCompleted.get())
            assertFalse(server.stagedFile.exists())
        } finally {
            server.abort()
            executor.shutdownNow()
        }
    }

    @Test
    fun rejectsChunkedIntegerOverflowNearLongMaxValueWith413AndDeletesTempFile() {
        val cacheDir = tempFolder.newFolder("cache-chunk-overflow")
        val executor = Executors.newSingleThreadExecutor()
        val maxBytes = 1024L
        val latch = CountDownLatch(1)
        val closedCompleted = AtomicBoolean(true)
        val server = AndroidStagedExportServer(
            cacheDir = cacheDir,
            maxBytes = maxBytes,
            onSessionClosed = { _, completed ->
                closedCompleted.set(completed)
                latch.countDown()
            },
        )
        try {
            server.start(executor)
            Socket("127.0.0.1", server.port).use { socket ->
                val out = socket.getOutputStream()
                val headers = buildString {
                    append("PUT ${server.uploadPath} HTTP/1.1\r\n")
                    append("Host: 127.0.0.1:${server.port}\r\n")
                    append("Origin: https://localhost\r\n")
                    append("X-Folia-Export-Token: ${server.token}\r\n")
                    append("Transfer-Encoding: chunked\r\n")
                    append("\r\n")
                }
                out.write(headers.toByteArray(StandardCharsets.US_ASCII))
                // First chunk: 16 bytes (total = 16 > 0), second chunk: 0x7fffffffffffffff (Long.MAX_VALUE)
                // Previously `total + chunkSize` overflowed to negative and bypassed maxBytes!
                val firstChunk = ByteArray(16) { 0x41 }
                val body = ByteArrayOutputStream().apply {
                    write("10\r\n".toByteArray(StandardCharsets.US_ASCII))
                    write(firstChunk)
                    write("\r\n".toByteArray(StandardCharsets.US_ASCII))
                    write("7fffffffffffffff\r\n".toByteArray(StandardCharsets.US_ASCII))
                    write(ByteArray(2048) { 0x42 })
                }.toByteArray()
                runCatching {
                    out.write(body)
                    out.flush()
                }
                val response = socket.getInputStream().bufferedReader(StandardCharsets.UTF_8).readText()
                assertTrue("Expected 413 Payload Too Large, got: $response", response.startsWith("HTTP/1.1 413"))
                assertTrue(response.contains("payload-too-large"))
            }
            assertTrue("Expected close callback after 413 abort", latch.await(5, TimeUnit.SECONDS))
            assertFalse(closedCompleted.get())
            assertFalse(server.isUploadComplete)
            assertFalse(server.stagedFile.exists())
            assertFalse(AndroidFileExportHelper.pendingExportTempFile(cacheDir, server.sessionId).exists())
        } finally {
            server.abort()
            executor.shutdownNow()
        }
    }
}
