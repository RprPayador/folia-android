package top.izuna.foliamajor.android

/**
 * Pure Kotlin RFC 4648 Base64 encoder/decoder supporting standard and URL-safe alphabets.
 * Avoids `java.util.Base64` (Android API 26+) and `android.util.Base64` so all production code
 * works identically on Android API 24+ and desktop JVM unit tests without desugaring overhead.
 */
object Base64Compat {
    private val STANDARD_ENCODE_TABLE =
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".toCharArray()
    private val URL_SAFE_ENCODE_TABLE =
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_".toCharArray()

    private val STANDARD_DECODE_TABLE = buildDecodeTable(STANDARD_ENCODE_TABLE)
    private val URL_SAFE_DECODE_TABLE = buildDecodeTable(URL_SAFE_ENCODE_TABLE)

    private fun buildDecodeTable(alphabet: CharArray): IntArray = IntArray(128) { -1 }.apply {
        for (i in alphabet.indices) {
            this[alphabet[i].code] = i
        }
    }

    /** Encodes bytes using the RFC 4648 standard Base64 alphabet with `=` padding. */
    fun encodeToString(input: ByteArray, padding: Boolean = true): String =
        encodeWithTable(input, STANDARD_ENCODE_TABLE, padding)

    /** Encodes bytes using the RFC 4648 URL-safe Base64 alphabet (`-` and `_`). */
    fun encodeUrlSafeToString(input: ByteArray, padding: Boolean = true): String =
        encodeWithTable(input, URL_SAFE_ENCODE_TABLE, padding)

    /** Decodes a standard RFC 4648 Base64 string (accepting padded or unpadded input). */
    fun decode(input: String): ByteArray = decodeWithTable(input, STANDARD_DECODE_TABLE)

    /** Decodes a URL-safe RFC 4648 Base64 string (accepting padded or unpadded input). */
    fun decodeUrlSafe(input: String): ByteArray = decodeWithTable(input, URL_SAFE_DECODE_TABLE)

    private fun encodeWithTable(input: ByteArray, alphabet: CharArray, padding: Boolean): String {
        if (input.isEmpty()) return ""
        val fullGroups = input.size / 3
        val rem = input.size % 3
        val outLen = fullGroups * 4 + when (rem) {
            0 -> 0
            1 -> if (padding) 4 else 2
            else -> if (padding) 4 else 3
        }
        val out = CharArray(outLen)
        var i = 0
        var o = 0
        val fullEnd = fullGroups * 3
        while (i < fullEnd) {
            val b0 = input[i++].toInt() and 0xff
            val b1 = input[i++].toInt() and 0xff
            val b2 = input[i++].toInt() and 0xff
            out[o++] = alphabet[b0 ushr 2]
            out[o++] = alphabet[((b0 and 0x03) shl 4) or (b1 ushr 4)]
            out[o++] = alphabet[((b1 and 0x0f) shl 2) or (b2 ushr 6)]
            out[o++] = alphabet[b2 and 0x3f]
        }
        when (rem) {
            1 -> {
                val b0 = input[i].toInt() and 0xff
                out[o++] = alphabet[b0 ushr 2]
                out[o++] = alphabet[(b0 and 0x03) shl 4]
                if (padding) {
                    out[o++] = '='
                    out[o] = '='
                }
            }
            2 -> {
                val b0 = input[i++].toInt() and 0xff
                val b1 = input[i].toInt() and 0xff
                out[o++] = alphabet[b0 ushr 2]
                out[o++] = alphabet[((b0 and 0x03) shl 4) or (b1 ushr 4)]
                out[o++] = alphabet[(b1 and 0x0f) shl 2]
                if (padding) {
                    out[o] = '='
                }
            }
        }
        return String(out)
    }

    private fun decodeWithTable(input: String, table: IntArray): ByteArray {
        val len = input.length
        if (len == 0) return ByteArray(0)

        val padCount = if (input[len - 1] == '=') {
            if (len % 4 != 0) {
                throw IllegalArgumentException("Invalid Base64 padded length: $len")
            }
            if (len >= 2 && input[len - 2] == '=') 2 else 1
        } else {
            0
        }

        val dataLen = len - padCount
        val rem = dataLen % 4
        if (rem == 1) {
            throw IllegalArgumentException("Invalid Base64 data length: $dataLen")
        }

        val outLen = (dataLen / 4) * 3 + when (rem) {
            2 -> 1
            3 -> 2
            else -> 0
        }
        val out = ByteArray(outLen)
        var i = 0
        var o = 0
        val fullEnd = (dataLen / 4) * 4
        while (i < fullEnd) {
            val c0 = decodeChar(input[i++], table)
            val c1 = decodeChar(input[i++], table)
            val c2 = decodeChar(input[i++], table)
            val c3 = decodeChar(input[i++], table)
            val packed = (c0 shl 18) or (c1 shl 12) or (c2 shl 6) or c3
            out[o++] = (packed ushr 16).toByte()
            out[o++] = (packed ushr 8).toByte()
            out[o++] = packed.toByte()
        }
        when (rem) {
            2 -> {
                val c0 = decodeChar(input[i++], table)
                val c1 = decodeChar(input[i], table)
                out[o] = ((c0 shl 2) or (c1 ushr 4)).toByte()
            }
            3 -> {
                val c0 = decodeChar(input[i++], table)
                val c1 = decodeChar(input[i++], table)
                val c2 = decodeChar(input[i], table)
                out[o++] = ((c0 shl 2) or (c1 ushr 4)).toByte()
                out[o] = (((c1 and 0x0f) shl 4) or (c2 ushr 2)).toByte()
            }
        }
        return out
    }

    private fun decodeChar(ch: Char, table: IntArray): Int {
        val code = ch.code
        if (code >= table.size) {
            throw IllegalArgumentException("Illegal Base64 character: $ch")
        }
        val value = table[code]
        if (value < 0) {
            throw IllegalArgumentException("Illegal Base64 character: $ch")
        }
        return value
    }
}
