package top.izuna.foliamajor.android.netease

import android.annotation.SuppressLint
import org.json.JSONObject
import top.izuna.foliamajor.android.Base64Compat
import java.io.ByteArrayInputStream
import java.math.BigInteger
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.security.KeyFactory
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.interfaces.RSAPublicKey
import java.security.spec.X509EncodedKeySpec
import java.util.Locale
import java.util.zip.GZIPInputStream
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.IvParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * Pure JVM/Android implementation of NetEase Cloud Music WEAPI, EAPI, and XEAPI cryptography.
 * Matches `@neteasecloudmusicapienhanced/api` v4.41.1 without requiring an external server.
 */
object NeteaseCrypto {
    private val random = SecureRandom()

    private val IV_BYTES = "0102030405060708".toByteArray(StandardCharsets.UTF_8)
    private val PRESET_KEY_BYTES = "0CoJUm6Qyw8W8jud".toByteArray(StandardCharsets.UTF_8)
    private val EAPI_KEY_BYTES = "e82ckenh8dichen8".toByteArray(StandardCharsets.UTF_8)
    private val XEAPI_STATIC_KEY_BYTES = hexToBytes("ab1d5a430f6bb04a3f01e81ddd72bd916d5ce591248ac128714806d7f8fb1b84")
    private val XEAPI_SIGN_KEY_BYTES = "mUHCwVNWJbunMqAHf5MImuirT6plvs6VSFW62MGHstFQxhBGdEoIhLItH3djc4+FB/OKty3+lL2rGeoFBpVe5g=="
        .toByteArray(StandardCharsets.UTF_8)

    private const val BASE62 = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
    private const val ID_XOR_KEY = "3go8&\$8*3*3h0k(2)2"

    private const val RSA_PUBLIC_KEY_DER_B64 =
        "MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDgtQn2JZ34ZC28NWYpAUd98iZ3" +
            "7BUrX/aKzmFbt7clFSs6sXqHauqKWqdtLkF2KexO40H1YTX8z2lSgBBOAxLsvakl" +
            "V8k4cBFK9snQXE9/DDaFt6Rr7iVZMldczhC0JNgTz+SHXT6CBHuX3e9SdB1Ua44o" +
            "ncaTWz7OBGLbCiK45wIDAQAB"

    private val rsaPublicKey: RSAPublicKey by lazy {
        val der = Base64Compat.decode(RSA_PUBLIC_KEY_DER_B64)
        KeyFactory.getInstance("RSA").generatePublic(X509EncodedKeySpec(der)) as RSAPublicKey
    }

    // RFC 7748 Curve25519 constants
    // Use BigInteger.valueOf(2) instead of BigInteger.TWO (Android API 33+) for API 24+ compatibility.
    private val BIG_INTEGER_TWO = BigInteger.valueOf(2)
    private val P_25519 = BigInteger.ONE.shiftLeft(255).subtract(BigInteger.valueOf(19))
    private val A24_25519 = BigInteger.valueOf(121665)
    private val X25519_BASEPOINT = ByteArray(32).apply { this[0] = 9 }

    data class XeapiPublicKeyState(
        val version: String,
        val publicKey: String,
        val sk: String,
    )

    fun weapi(payloadJson: String): Map<String, String> {
        val secretKeyBuilder = StringBuilder(16)
        repeat(16) {
            secretKeyBuilder.append(BASE62[random.nextInt(BASE62.length)])
        }
        val secretKey = secretKeyBuilder.toString()
        val firstPass = aesCbcBase64(payloadJson.toByteArray(StandardCharsets.UTF_8), PRESET_KEY_BYTES, IV_BYTES)
        val params = aesCbcBase64(firstPass.toByteArray(StandardCharsets.UTF_8), secretKey.toByteArray(StandardCharsets.UTF_8), IV_BYTES)
        val encSecKey = rsaEncryptNoPaddingHex(secretKey.reversed().toByteArray(StandardCharsets.UTF_8))
        return mapOf(
            "params" to params,
            "encSecKey" to encSecKey,
        )
    }

    fun eapi(uri: String, payloadJson: String): Map<String, String> {
        val digest = md5Hex("nobody${uri}use${payloadJson}md5forencrypt")
        val message = "${uri}-36cd479b6b5-${payloadJson}-36cd479b6b5-${digest}"
        val encrypted = aesEcbEncrypt(EAPI_KEY_BYTES, message.toByteArray(StandardCharsets.UTF_8))
        return mapOf("params" to bytesToHexUpper(encrypted))
    }

    fun xeapiSign(timestamp: String, nonce: String): String {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(XEAPI_SIGN_KEY_BYTES, "HmacSHA256"))
        val digest = mac.doFinal((timestamp + nonce).toByteArray(StandardCharsets.UTF_8))
        return Base64Compat.encodeToString(digest)
    }

    fun xeapiDecryptPublicKey(encryptedDataB64: String): XeapiPublicKeyState {
        val cipherBytes = Base64Compat.decode(encryptedDataB64)
        val plainBytes = aesEcbDecrypt(XEAPI_STATIC_KEY_BYTES, cipherBytes)
        val json = JSONObject(String(plainBytes, StandardCharsets.UTF_8))
        return XeapiPublicKeyState(
            version = json.optString("version", ""),
            publicKey = json.optString("publicKey", ""),
            sk = json.optString("sk", ""),
        )
    }

    fun xeapi(
        uri: String,
        formParams: Map<String, String>,
        publicKeyState: XeapiPublicKeyState,
        os: String = "android",
    ): Map<String, String> {
        val fields = JSONObject()
        val cleanParams = formParams.filterKeys { it != "e_r" }
        if (cleanParams.isNotEmpty()) {
            fields.put("content", encodeForm(cleanParams))
        }
        val queryIdx = uri.indexOf('?')
        val existingQuery = if (queryIdx >= 0 && queryIdx + 1 < uri.length) uri.substring(queryIdx + 1) else ""
        fields.put("queryString", if (existingQuery.isNotEmpty()) "$existingQuery&e_r=true" else "e_r=true")

        val dynamicKey = ByteArray(16).also { random.nextBytes(it) }
        val plaintext = fields.toString().toByteArray(StandardCharsets.UTF_8)

        val firstAes = aesEcbEncrypt(XEAPI_STATIC_KEY_BYTES, plaintext)
        val transformed = xeapiMidTransform(firstAes)
        val cBytes = aesEcbEncrypt(dynamicKey, transformed)

        val sBytes = xeapiEncryptS(dynamicKey, publicKeyState, os)
        val rBytes = aesEcbEncrypt(
            XEAPI_STATIC_KEY_BYTES,
            "${publicKeyState.version}|".toByteArray(StandardCharsets.UTF_8),
        )

        return mapOf(
            "C" to Base64Compat.encodeUrlSafeToString(cBytes, padding = false),
            "S" to Base64Compat.encodeToString(sBytes),
            "R" to Base64Compat.encodeToString(rBytes),
        )
    }

    fun xeapiResDecrypt(body: ByteArray): String {
        val decrypted = aesEcbDecrypt(EAPI_KEY_BYTES, body)
        val plain = if (decrypted.size >= 2 && decrypted[0] == 0x1f.toByte() && decrypted[1] == 0x8b.toByte()) {
            GZIPInputStream(ByteArrayInputStream(decrypted)).use { it.readBytes() }
        } else {
            decrypted
        }
        return String(plain, StandardCharsets.UTF_8)
    }

    fun encodeAnonymousUsername(deviceId: String): String {
        val xored = ByteArray(deviceId.length)
        for (i in deviceId.indices) {
            xored[i] = (deviceId[i].code xor ID_XOR_KEY[i % ID_XOR_KEY.length].code).toByte()
        }
        val md5 = MessageDigest.getInstance("MD5").digest(xored)
        val encodedDigest = Base64Compat.encodeToString(md5)
        return Base64Compat.encodeToString("$deviceId $encodedDigest".toByteArray(StandardCharsets.UTF_8))
    }

    fun generateDeviceId(): String {
        val bytes = ByteArray(26).also { random.nextBytes(it) }
        return bytesToHexUpper(bytes)
    }

    fun generateNumericNonce(length: Int = 16): String {
        val sb = StringBuilder(length)
        repeat(length) { sb.append(random.nextInt(10)) }
        return sb.toString()
    }

    /**
     * Pure RFC 7748 X25519 scalar multiplication on Curve25519.
     * Works identically on all Android API levels (24+) and desktop JVMs.
     */
    fun x25519(scalarInput: ByteArray, uInput: ByteArray): ByteArray {
        require(scalarInput.size == 32 && uInput.size == 32) { "X25519 requires 32-byte inputs" }
        val kBytes = scalarInput.copyOf()
        kBytes[0] = (kBytes[0].toInt() and 248).toByte()
        kBytes[31] = (kBytes[31].toInt() and 127).toByte()
        kBytes[31] = (kBytes[31].toInt() or 64).toByte()

        val uBytes = uInput.copyOf()
        uBytes[31] = (uBytes[31].toInt() and 127).toByte()

        val k = decodeLittleEndian(kBytes)
        val x1 = decodeLittleEndian(uBytes).mod(P_25519)

        var x2 = BigInteger.ONE
        var z2 = BigInteger.ZERO
        var x3 = x1
        var z3 = BigInteger.ONE
        var swap = 0

        for (t in 254 downTo 0) {
            val kt = if (k.testBit(t)) 1 else 0
            swap = swap xor kt
            if (swap != 0) {
                val tx = x2; x2 = x3; x3 = tx
                val tz = z2; z2 = z3; z3 = tz
            }
            swap = kt

            val a = x2.add(z2).mod(P_25519)
            val aa = a.multiply(a).mod(P_25519)
            val b = x2.subtract(z2).mod(P_25519)
            val bb = b.multiply(b).mod(P_25519)
            val e = aa.subtract(bb).mod(P_25519)
            val c = x3.add(z3).mod(P_25519)
            val d = x3.subtract(z3).mod(P_25519)
            val da = d.multiply(a).mod(P_25519)
            val cb = c.multiply(b).mod(P_25519)

            val sum = da.add(cb).mod(P_25519)
            val diff = da.subtract(cb).mod(P_25519)
            x3 = sum.multiply(sum).mod(P_25519)
            z3 = x1.multiply(diff.multiply(diff).mod(P_25519)).mod(P_25519)
            x2 = aa.multiply(bb).mod(P_25519)
            z2 = e.multiply(aa.add(A24_25519.multiply(e)).mod(P_25519)).mod(P_25519)
        }

        if (swap != 0) {
            val tx = x2; x2 = x3; x3 = tx
            val tz = z2; z2 = z3; z3 = tz
        }

        val result = x2.multiply(z2.modPow(P_25519.subtract(BIG_INTEGER_TWO), P_25519)).mod(P_25519)
        return encodeLittleEndian(result)
    }

    fun x25519PublicKey(privateKey: ByteArray): ByteArray = x25519(privateKey, X25519_BASEPOINT)

    private data class XeapiEphemeralCacheKey(
        val version: String,
        val publicKey: String,
    )

    private class CachedXeapiEphemeralKey(
        val ephemeralPub: ByteArray,
        val aesKey: ByteArray,
    )

    private const val MAX_XEAPI_KEY_CACHE_ENTRIES = 8
    private val xeapiEphemeralKeyCache = java.util.concurrent.ConcurrentHashMap<XeapiEphemeralCacheKey, CachedXeapiEphemeralKey>()

    internal fun clearXeapiKeyCache() {
        xeapiEphemeralKeyCache.clear()
    }

    private fun getOrCreateXeapiEphemeralKey(publicKeyState: XeapiPublicKeyState): CachedXeapiEphemeralKey {
        val cacheKey = XeapiEphemeralCacheKey(publicKeyState.version, publicKeyState.publicKey)
        xeapiEphemeralKeyCache[cacheKey]?.let { return it }

        val peerRaw = Base64Compat.decode(publicKeyState.publicKey)
        val ephemeralPriv = ByteArray(32).also { random.nextBytes(it) }
        val ephemeralPub = x25519PublicKey(ephemeralPriv)
        val sharedSecret = x25519(ephemeralPriv, peerRaw)
        val aesKey = deriveX25519AesKey(sharedSecret, ephemeralPub)
        val created = CachedXeapiEphemeralKey(ephemeralPub, aesKey)

        if (xeapiEphemeralKeyCache.size >= MAX_XEAPI_KEY_CACHE_ENTRIES) {
            xeapiEphemeralKeyCache.clear()
        }
        return xeapiEphemeralKeyCache.putIfAbsent(cacheKey, created) ?: created
    }

    private fun xeapiEncryptS(dynamicKey: ByteArray, publicKeyState: XeapiPublicKeyState, os: String): ByteArray {
        val cached = getOrCreateXeapiEphemeralKey(publicKeyState)
        val ephemeralPub = cached.ephemeralPub
        val aesKey = cached.aesKey
        val iv = ByteArray(12).also { random.nextBytes(it) }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(aesKey, "AES"), GCMParameterSpec(128, iv))

        val plaintext = "${Base64Compat.encodeToString(dynamicKey)}|$os|${publicKeyState.sk}"
            .toByteArray(StandardCharsets.UTF_8)
        val encryptedWithTag = cipher.doFinal(plaintext)

        return ByteArray(ephemeralPub.size + iv.size + encryptedWithTag.size).apply {
            System.arraycopy(ephemeralPub, 0, this, 0, ephemeralPub.size)
            System.arraycopy(iv, 0, this, ephemeralPub.size, iv.size)
            System.arraycopy(encryptedWithTag, 0, this, ephemeralPub.size + iv.size, encryptedWithTag.size)
        }
    }

    private fun deriveX25519AesKey(sharedSecret: ByteArray, ephemeralPub: ByteArray): ByteArray {
        val zero32 = ByteArray(32)
        val prk = hmacSha256(zero32, if (sharedSecret.isNotEmpty()) sharedSecret else zero32)
        val info = ByteArray(ephemeralPub.size + 1).apply {
            System.arraycopy(ephemeralPub, 0, this, 0, ephemeralPub.size)
            this[ephemeralPub.size] = 1
        }
        return hmacSha256(prk, info).copyOf(16)
    }

    private fun xeapiMidTransform(ciphertext: ByteArray): ByteArray {
        val rand = ByteArray(16).also { random.nextBytes(it) }
        val xored = ByteArray(ciphertext.size)
        for (i in ciphertext.indices) {
            xored[i] = (ciphertext[i].toInt() xor rand[i and 0x0f].toInt()).toByte()
        }
        val rot = if (xored.isEmpty()) 0 else ((rand[0].toInt() and 0x0f) % xored.size)
        return ByteArray(rand.size + xored.size).apply {
            System.arraycopy(rand, 0, this, 0, rand.size)
            if (xored.isNotEmpty()) {
                val tailLen = xored.size - rot
                System.arraycopy(xored, rot, this, rand.size, tailLen)
                System.arraycopy(xored, 0, this, rand.size + tailLen, rot)
            }
        }
    }

    private fun hmacSha256(key: ByteArray, data: ByteArray): ByteArray {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(key, "HmacSHA256"))
        return mac.doFinal(data)
    }

    private fun aesCbcBase64(data: ByteArray, key: ByteArray, iv: ByteArray): String {
        val cipher = Cipher.getInstance("AES/CBC/PKCS5Padding")
        cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), IvParameterSpec(iv))
        return Base64Compat.encodeToString(cipher.doFinal(data))
    }

    // NetEase Cloud Music EAPI upstream protocol mandates AES/ECB/PKCS5Padding; cannot be changed without breaking compatibility.
    @SuppressLint("GetInstance")
    private fun aesEcbEncrypt(key: ByteArray, data: ByteArray): ByteArray {
        val cipher = Cipher.getInstance("AES/ECB/PKCS5Padding")
        cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"))
        return cipher.doFinal(data)
    }

    // NetEase Cloud Music EAPI upstream protocol mandates AES/ECB/PKCS5Padding; cannot be changed without breaking compatibility.
    @SuppressLint("GetInstance")
    private fun aesEcbDecrypt(key: ByteArray, data: ByteArray): ByteArray {
        val cipher = Cipher.getInstance("AES/ECB/PKCS5Padding")
        cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"))
        return cipher.doFinal(data)
    }

    private fun rsaEncryptNoPaddingHex(plain: ByteArray): String {
        val m = BigInteger(1, plain)
        val c = m.modPow(rsaPublicKey.publicExponent, rsaPublicKey.modulus)
        val hex = c.toString(16)
        val targetLen = (rsaPublicKey.modulus.bitLength() + 7) / 8 * 2
        return if (hex.length >= targetLen) hex else "0".repeat(targetLen - hex.length) + hex
    }

    private fun md5Hex(input: String): String {
        val bytes = MessageDigest.getInstance("MD5").digest(input.toByteArray(StandardCharsets.UTF_8))
        val sb = StringBuilder(bytes.size * 2)
        for (b in bytes) {
            sb.append(String.format(Locale.US, "%02x", b.toInt() and 0xff))
        }
        return sb.toString()
    }

    fun encodeForm(params: Map<String, String>): String =
        params.entries.joinToString("&") { (k, v) ->
            "${URLEncoder.encode(k, "UTF-8")}=${URLEncoder.encode(v, "UTF-8")}"
        }

    fun hexToBytes(hex: String): ByteArray {
        val len = hex.length / 2
        return ByteArray(len) { i ->
            hex.substring(i * 2, i * 2 + 2).toInt(16).toByte()
        }
    }

    fun bytesToHexUpper(bytes: ByteArray): String {
        val chars = "0123456789ABCDEF"
        val out = CharArray(bytes.size * 2)
        for (i in bytes.indices) {
            val v = bytes[i].toInt() and 0xff
            out[i * 2] = chars[v ushr 4]
            out[i * 2 + 1] = chars[v and 0x0f]
        }
        return String(out)
    }

    private fun decodeLittleEndian(bytes: ByteArray): BigInteger {
        val reversed = ByteArray(bytes.size) { i -> bytes[bytes.size - 1 - i] }
        return BigInteger(1, reversed)
    }

    private fun encodeLittleEndian(value: BigInteger): ByteArray {
        val bigEndian = value.toByteArray()
        val out = ByteArray(32)
        var srcIdx = bigEndian.size - 1
        var dstIdx = 0
        while (srcIdx >= 0 && dstIdx < 32) {
            out[dstIdx++] = bigEndian[srcIdx--]
        }
        return out
    }
}
