package top.izuna.foliamajor.android.netease

import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import top.izuna.foliamajor.android.Base64Compat
import java.io.ByteArrayOutputStream
import java.io.DataOutputStream
import java.util.zip.CRC32
import java.util.zip.Deflater
import java.util.zip.DeflaterOutputStream

/**
 * Generates crisp PNG data URLs for NetEase QR sign-in locally without Android Bitmap dependency,
 * allowing full JVM unit testing as well as zero-latency QR rendering on device.
 */
object NeteaseQrGenerator {
    fun toPngDataUrl(content: String, sizePx: Int = 256): String {
        val hints = mapOf(
            EncodeHintType.MARGIN to 2,
            EncodeHintType.CHARACTER_SET to "UTF-8",
        )
        val matrix = QRCodeWriter().encode(content, BarcodeFormat.QR_CODE, sizePx, sizePx, hints)
        val pngBytes = encodeGrayscalePng(matrix.width, matrix.height) { x, y ->
            if (matrix.get(x, y)) 0x12 else 0xFF
        }
        return "data:image/png;base64,${Base64Compat.encodeToString(pngBytes)}"
    }

    private fun encodeGrayscalePng(width: Int, height: Int, pixelGray: (Int, Int) -> Int): ByteArray {
        val out = ByteArrayOutputStream()
        // PNG signature
        out.write(byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A))

        // IHDR: 8-bit grayscale (colorType=0)
        val ihdr = ByteArrayOutputStream()
        DataOutputStream(ihdr).use { dos ->
            dos.writeInt(width)
            dos.writeInt(height)
            dos.writeByte(8) // bit depth
            dos.writeByte(0) // grayscale
            dos.writeByte(0) // compression
            dos.writeByte(0) // filter
            dos.writeByte(0) // interlace
        }
        writeChunk(out, "IHDR", ihdr.toByteArray())

        // IDAT: scanlines with filter byte 0
        val rawScanlines = ByteArray(height * (width + 1))
        var idx = 0
        for (y in 0 until height) {
            rawScanlines[idx++] = 0
            for (x in 0 until width) {
                rawScanlines[idx++] = pixelGray(x, y).toByte()
            }
        }
        val compressed = ByteArrayOutputStream()
        DeflaterOutputStream(compressed, Deflater(Deflater.BEST_SPEED)).use { dos ->
            dos.write(rawScanlines)
        }
        writeChunk(out, "IDAT", compressed.toByteArray())
        writeChunk(out, "IEND", ByteArray(0))
        return out.toByteArray()
    }

    private fun writeChunk(out: ByteArrayOutputStream, type: String, data: ByteArray) {
        val typeBytes = type.toByteArray(Charsets.US_ASCII)
        val dos = DataOutputStream(out)
        dos.writeInt(data.size)
        out.write(typeBytes)
        out.write(data)
        val crc = CRC32()
        crc.update(typeBytes)
        crc.update(data)
        dos.writeInt(crc.value.toInt())
    }
}
