package top.izuna.foliamajor.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

// AndroidUriParser 纯 Kotlin 宽松 URI 解析与安全边界的 JVM 单元测试。

class AndroidUriParserTest {

    @Test
    fun parsesContentAndFoliaUrisWithUnencodedSpacesBracketsCjkAndPlus() {
        val contentUri = "content://com.example.files/external/[FLAC] 周杰伦 - 晴天 (Live) + Bonus.flac?token=a+b c#part [1]"
        val parsedContent = AndroidUriParser.parse(contentUri)
        assertNotNull(parsedContent)
        assertEquals("content", parsedContent?.scheme)
        assertEquals("com.example.files", parsedContent?.rawAuthority)
        assertEquals("com.example.files", parsedContent?.host)
        assertEquals("/external/[FLAC] 周杰伦 - 晴天 (Live) + Bonus.flac", parsedContent?.rawPath)
        assertEquals("token=a+b c", parsedContent?.rawQuery)
        assertEquals("part [1]", parsedContent?.rawFragment)

        val foliaUri = "FOLIA://search?q=周杰伦 晴天 [Live]"
        val parsedFolia = AndroidUriParser.parse(foliaUri)
        assertNotNull(parsedFolia)
        assertEquals("folia", parsedFolia?.scheme)
        assertEquals("search", parsedFolia?.rawAuthority)
        assertEquals("search", parsedFolia?.host)
        assertEquals("", parsedFolia?.rawPath)
        assertEquals("q=周杰伦 晴天 [Live]", parsedFolia?.rawQuery)
        assertNull(parsedFolia?.rawFragment)

        val withPortAndUser = AndroidUriParser.parse("content://user@com.example.provider:8443/path/song.mp3")
        assertNotNull(withPortAndUser)
        assertEquals("user@com.example.provider:8443", withPortAndUser?.rawAuthority)
        assertEquals("com.example.provider", withPortAndUser?.host)
        assertEquals("/path/song.mp3", withPortAndUser?.rawPath)

        val ipv6Uri = AndroidUriParser.parse("http://[::1]:8080/track [1].flac")
        assertNotNull(ipv6Uri)
        assertEquals("[::1]", ipv6Uri?.host)
        assertEquals("/track [1].flac", ipv6Uri?.rawPath)

        val fileUri = AndroidUriParser.parse("file:///sdcard/Music/song [1].mp3")
        assertNotNull(fileUri)
        assertEquals("file", fileUri?.scheme)
        assertEquals("", fileUri?.rawAuthority)
        assertNull(fileUri?.host)
        assertEquals("/sdcard/Music/song [1].mp3", fileUri?.rawPath)
    }

    @Test
    fun rejectsBlankControlCharsInvalidSchemeAndMalformedAuthority() {
        assertNull(AndroidUriParser.parse(null))
        assertNull(AndroidUriParser.parse(""))
        assertNull(AndroidUriParser.parse("   "))
        assertNull(AndroidUriParser.parse("no-scheme-here"))
        assertNull(AndroidUriParser.parse("://missing-scheme/path"))
        assertNull(AndroidUriParser.parse("1invalid://host/path"))
        assertNull(AndroidUriParser.parse("bad_scheme://host/path"))
        assertNull(AndroidUriParser.parse("content://bad authority/path.mp3"))
        assertNull(AndroidUriParser.parse("content://bad\\authority/path.mp3"))
        assertNull(AndroidUriParser.parse("content://com.example.files/song\u0000.mp3"))
        assertNull(AndroidUriParser.parse("content://com.example.files/song\r\n.mp3"))
        assertNull(AndroidUriParser.parse("folia://search?q=test\ninject"))
        assertNull(AndroidUriParser.parse("folia://search?q=test\u007Fdel"))
        assertNull(AndroidUriParser.parse("\u0000content://com.example.files/song.mp3"))
        assertNull(AndroidUriParser.parse("content://com.example.files/song.mp3\r\n"))

        // Invalid port in authority yields null host so it cannot spoof allowed hosts.
        val badPort = AndroidUriParser.parse("folia://search:notaport?q=hi")
        assertNotNull(badPort)
        assertNull(badPort?.host)

        assertTrue(AndroidUriParser.containsAsciiControlChar("abc\u0000def"))
        assertTrue(AndroidUriParser.containsAsciiControlChar("abc\rdef"))
        assertTrue(AndroidUriParser.containsAsciiControlChar("abc\ndef"))
        assertTrue(AndroidUriParser.containsAsciiControlChar("abc\u007Fdef"))
        assertFalse(AndroidUriParser.containsAsciiControlChar("[FLAC] 周杰伦 - 晴天 (Live) + 1.flac"))
    }
}
