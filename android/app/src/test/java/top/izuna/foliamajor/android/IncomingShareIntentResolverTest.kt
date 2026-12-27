package top.izuna.foliamajor.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class IncomingShareIntentResolverTest {

    @Test
    fun routesBandcampAndSoundCloudVerificationLinksToVerificationFlow() {
        val intentState = MainActivityIntentState()
        val bandcampInput = IncomingShareInput(
            action = IncomingShareIntentResolver.ACTION_SEND,
            mimeType = "text/plain",
            extraText = "Sign in to Bandcamp: https://bandcamp.com/login_verify?token=abc123",
        )
        val bandcampOutcome = IncomingShareIntentResolver.dispatch(bandcampInput, intentState)
        assertTrue(bandcampOutcome is IncomingShareDispatchOutcome.DeliverVerificationLink)
        val bcLink = (bandcampOutcome as IncomingShareDispatchOutcome.DeliverVerificationLink).detected
        assertEquals("bandcamp", bcLink.sourceId)
        assertEquals("https://bandcamp.com/login_verify?token=abc123", bcLink.url)

        // Replaying the exact same verification link is deduplicated.
        val duplicateOutcome = IncomingShareIntentResolver.dispatch(bandcampInput, intentState)
        assertEquals(IncomingShareDispatchOutcome.Duplicate, duplicateOutcome)

        val soundCloudInput = IncomingShareInput(
            action = IncomingShareIntentResolver.ACTION_SEND,
            mimeType = "text/plain; charset=utf-8",
            extraText = "Confirm your SoundCloud login https://soundcloud.com/verify?code=xyz",
        )
        val scOutcome = IncomingShareIntentResolver.dispatch(soundCloudInput, intentState)
        assertTrue(scOutcome is IncomingShareDispatchOutcome.DeliverVerificationLink)
        val scLink = (scOutcome as IncomingShareDispatchOutcome.DeliverVerificationLink).detected
        assertEquals("soundcloud", scLink.sourceId)
        assertEquals("https://soundcloud.com/verify?code=xyz", scLink.url)
    }

    @Test
    fun extractsOrdinaryMusicShareLinkAndQueryHintFromMixedChineseText() {
        val intentState = MainActivityIntentState()
        val input = IncomingShareInput(
            action = IncomingShareIntentResolver.ACTION_SEND,
            mimeType = "text/plain",
            extraText = "分享周杰伦的单曲《夜曲》：https://music.163.com/song?id=186016（来自@网易云音乐）",
            extraSubject = "夜曲 - 周杰伦",
        )

        val outcome = IncomingShareIntentResolver.dispatch(input, intentState, nextSeq = { 10L })
        assertTrue(outcome is IncomingShareDispatchOutcome.DeliverSharedContent)
        val payload = (outcome as IncomingShareDispatchOutcome.DeliverSharedContent).payload
        assertEquals("https://music.163.com/song?id=186016", payload.url)
        assertEquals("夜曲 - 周杰伦", payload.subject)
        assertEquals("分享周杰伦的单曲《夜曲》 （来自@网易云音乐）", payload.queryHint)
        assertEquals(10L, payload.seq)

        // Re-sharing the same ordinary music URL is allowed and receives a fresh seq.
        val repeated = IncomingShareIntentResolver.dispatch(input, intentState, nextSeq = { 11L })
        assertTrue(repeated is IncomingShareDispatchOutcome.DeliverSharedContent)
        val repeatedPayload = (repeated as IncomingShareDispatchOutcome.DeliverSharedContent).payload
        assertEquals("https://music.163.com/song?id=186016", repeatedPayload.url)
        assertEquals(11L, repeatedPayload.seq)
    }

    @Test
    fun handlesUrlOnlyShareWithAndWithoutSubject() {
        val intentState = MainActivityIntentState()
        val withSubject = IncomingShareInput(
            action = IncomingShareIntentResolver.ACTION_SEND,
            mimeType = "text/plain",
            extraText = "https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT",
            extraSubject = "Never Gonna Give You Up",
        )
        val first = IncomingShareIntentResolver.dispatch(withSubject, intentState, nextSeq = { 1L })
        assertTrue(first is IncomingShareDispatchOutcome.DeliverSharedContent)
        val firstPayload = (first as IncomingShareDispatchOutcome.DeliverSharedContent).payload
        assertEquals("https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT", firstPayload.url)
        assertEquals("Never Gonna Give You Up", firstPayload.queryHint)

        val withoutSubject = IncomingShareInput(
            action = IncomingShareIntentResolver.ACTION_SEND,
            mimeType = "text/plain",
            extraText = "https://y.qq.com/n/ryqq/playlist/1234567890",
        )
        val second = IncomingShareIntentResolver.dispatch(withoutSubject, intentState, nextSeq = { 2L })
        assertTrue(second is IncomingShareDispatchOutcome.DeliverSharedContent)
        val secondPayload = (second as IncomingShareDispatchOutcome.DeliverSharedContent).payload
        assertEquals("https://y.qq.com/n/ryqq/playlist/1234567890", secondPayload.url)
        assertEquals("https://y.qq.com/n/ryqq/playlist/1234567890", secondPayload.queryHint)
    }

    @Test
    fun handlesPlainTextAndSubjectOnlySharesWithoutUrl() {
        val intentState = MainActivityIntentState()
        val plainText = IncomingShareInput(
            action = IncomingShareIntentResolver.ACTION_SEND,
            mimeType = "text/plain",
            extraText = "Bohemian Rhapsody - Queen",
        )
        val plainOutcome = IncomingShareIntentResolver.dispatch(plainText, intentState, nextSeq = { 3L })
        assertTrue(plainOutcome is IncomingShareDispatchOutcome.DeliverSharedContent)
        val plainPayload = (plainOutcome as IncomingShareDispatchOutcome.DeliverSharedContent).payload
        assertNull(plainPayload.url)
        assertEquals("Bohemian Rhapsody - Queen", plainPayload.text)
        assertEquals("Bohemian Rhapsody - Queen", plainPayload.queryHint)

        val subjectOnly = IncomingShareInput(
            action = IncomingShareIntentResolver.ACTION_SEND,
            mimeType = "text/plain",
            extraText = "   ",
            extraSubject = "晴天 - 周杰伦",
        )
        val subjectOutcome = IncomingShareIntentResolver.dispatch(subjectOnly, intentState, nextSeq = { 4L })
        assertTrue(subjectOutcome is IncomingShareDispatchOutcome.DeliverSharedContent)
        val subjectPayload = (subjectOutcome as IncomingShareDispatchOutcome.DeliverSharedContent).payload
        assertNull(subjectPayload.url)
        assertEquals("晴天 - 周杰伦", subjectPayload.text)
        assertEquals("晴天 - 周杰伦", subjectPayload.queryHint)
    }

    @Test
    fun ignoresEmptyInvalidHistoryAndNonTextIntents() {
        val intentState = MainActivityIntentState()
        val cases = listOf(
            null,
            IncomingShareInput(action = "android.intent.action.VIEW", mimeType = "text/plain", extraText = "https://example.com"),
            IncomingShareInput(action = IncomingShareIntentResolver.ACTION_SEND, mimeType = "image/png", extraText = "https://example.com"),
            IncomingShareInput(action = IncomingShareIntentResolver.ACTION_SEND, mimeType = null, extraText = "https://example.com"),
            IncomingShareInput(
                action = IncomingShareIntentResolver.ACTION_SEND,
                mimeType = "text/plain",
                flags = IncomingShareIntentResolver.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY,
                extraText = "https://example.com",
            ),
            IncomingShareInput(action = IncomingShareIntentResolver.ACTION_SEND, mimeType = "text/plain", extraText = "   ", extraSubject = "  "),
            IncomingShareInput(action = IncomingShareIntentResolver.ACTION_SEND, mimeType = "text/plain", extraText = null, extraSubject = null),
        )
        for (input in cases) {
            assertEquals(
                IncomingShareDispatchOutcome.Ignored,
                IncomingShareIntentResolver.dispatch(input, intentState),
            )
        }
    }

    @Test
    fun buildWebDispatchScriptSafelyEscapesUntrustedCharacters() {
        val payload = SharedContentPayload(
            text = "Line1\n\"quoted\" 'single' </script> \\path",
            url = "https://example.com/track?a=1&b=2",
            subject = "Song <Title>",
            queryHint = "Song \"Title\"",
            seq = 99L,
        )
        val script = IncomingShareIntentResolver.buildWebDispatchScript(payload)
        assertNotNull(script)
        assertTrue(script.contains("window.__foliaPendingSharedContent = detail;"))
        assertTrue(script.contains("folia-android-shared-content"))
        assertTrue(script.contains("seq: 99"))
        assertTrue(script.contains("\\n"))
        assertTrue(script.contains("\\\"quoted\\\""))
        assertTrue(script.contains("\\u003c/script\\u003e"))
        assertTrue(script.contains("\\u0026"))
        assertTrue(script.contains("\\\\path"))
    }
}
