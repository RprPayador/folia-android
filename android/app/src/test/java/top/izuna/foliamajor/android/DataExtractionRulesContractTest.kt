package top.izuna.foliamajor.android

// 校验 Android 12+ D2D 规则、Android 11- 备份排除规则、Manifest 声明与 Lint 基线清理的契约单测。

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.w3c.dom.Document
import org.w3c.dom.Element
import java.io.File
import javax.xml.XMLConstants
import javax.xml.parsers.DocumentBuilderFactory

class DataExtractionRulesContractTest {

    companion object {
        private const val ANDROID_NS = "http://schemas.android.com/apk/res/android"
        private val REQUIRED_EXCLUDES = setOf(
            "sharedpref" to "folia_android_ai_secrets.xml",
            "sharedpref" to "folia_android_source_secrets.xml",
            "sharedpref" to "folia_soundcloud_oauth_pending.xml",
            "root" to "app_webview/",
        )
    }

    @Test
    fun dataExtractionRulesExcludeKeystoreSecretsAndWebViewInCloudAndDeviceTransfer() {
        val doc = parseXml(File(locateAndroidAppMainDir(), "res/xml/data_extraction_rules.xml"))
        assertEquals("data-extraction-rules", doc.documentElement.tagName)

        val cloudBackups = childElementsByTag(doc.documentElement, "cloud-backup")
        assertEquals("Expected exactly one <cloud-backup>", 1, cloudBackups.size)
        assertEquals("true", cloudBackups[0].getAttribute("disableIfNoEncryptionCapabilities"))

        val deviceTransfers = childElementsByTag(doc.documentElement, "device-transfer")
        assertEquals("Expected exactly one <device-transfer>", 1, deviceTransfers.size)

        val cloudExcludes = extractExcludes(cloudBackups[0])
        val d2dExcludes = extractExcludes(deviceTransfers[0])
        for (rule in REQUIRED_EXCLUDES) {
            assertTrue("Missing <cloud-backup> exclude $rule", cloudExcludes.contains(rule))
            assertTrue("Missing <device-transfer> exclude $rule", d2dExcludes.contains(rule))
        }
    }

    @Test
    fun legacyBackupRulesExcludeKeystoreSecretsAndWebView() {
        val doc = parseXml(File(locateAndroidAppMainDir(), "res/xml/backup_rules.xml"))
        assertEquals("full-backup-content", doc.documentElement.tagName)

        val excludes = extractExcludes(doc.documentElement)
        for (rule in REQUIRED_EXCLUDES) {
            assertTrue("Missing <full-backup-content> exclude $rule", excludes.contains(rule))
        }
    }

    @Test
    fun manifestDeclaresDataExtractionAndFullBackupRulesAndLintBaselineDropsSuppression() {
        val mainDir = locateAndroidAppMainDir()
        val manifestDoc = parseXml(File(mainDir, "AndroidManifest.xml"))
        val applications = childElementsByTag(manifestDoc.documentElement, "application")
        assertEquals(1, applications.size)

        val app = applications[0]
        assertEquals("false", app.getAttributeNS(ANDROID_NS, "allowBackup"))
        assertEquals("@xml/data_extraction_rules", app.getAttributeNS(ANDROID_NS, "dataExtractionRules"))
        assertEquals("@xml/backup_rules", app.getAttributeNS(ANDROID_NS, "fullBackupContent"))

        val appDir = requireNotNull(mainDir.parentFile?.parentFile) {
            "Could not resolve android/app directory from ${mainDir.absolutePath}"
        }
        val lintBaseline = File(appDir, "lint-baseline.xml")
        assertTrue("Expected lint-baseline.xml at ${lintBaseline.absolutePath}", lintBaseline.isFile)
        val baselineText = lintBaseline.readText()
        assertFalse(
            "lint-baseline.xml must no longer suppress DataExtractionRules",
            baselineText.contains("id=\"DataExtractionRules\""),
        )
    }

    private fun extractExcludes(parent: Element): Set<Pair<String, String>> =
        childElementsByTag(parent, "exclude")
            .map { it.getAttribute("domain") to it.getAttribute("path") }
            .toSet()

    private fun parseXml(file: File): Document {
        assertTrue("Expected XML file at ${file.absolutePath}", file.isFile)
        val factory = DocumentBuilderFactory.newInstance().apply {
            isNamespaceAware = true
            setFeature(XMLConstants.FEATURE_SECURE_PROCESSING, true)
            setFeature("http://apache.org/xml/features/disallow-doctype-decl", true)
        }
        return factory.newDocumentBuilder().parse(file)
    }

    private fun childElementsByTag(parent: Element, tagName: String): List<Element> {
        val out = ArrayList<Element>()
        val children = parent.childNodes
        for (i in 0 until children.length) {
            val node = children.item(i)
            if (node is Element && node.tagName == tagName) {
                out.add(node)
            }
        }
        return out
    }

    private fun locateAndroidAppMainDir(): File {
        val cwd = File(System.getProperty("user.dir") ?: ".")
        val candidates = listOf(
            File(cwd, "src/main"),
            File(cwd, "app/src/main"),
            File(cwd, "android/app/src/main"),
        )
        return candidates.firstOrNull { File(it, "AndroidManifest.xml").isFile }
            ?: error("Could not locate android/app/src/main from working dir ${cwd.absolutePath}")
    }
}
