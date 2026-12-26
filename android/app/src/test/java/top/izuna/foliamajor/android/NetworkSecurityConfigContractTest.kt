package top.izuna.foliamajor.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.w3c.dom.Document
import org.w3c.dom.Element
import java.io.File
import javax.xml.XMLConstants
import javax.xml.parsers.DocumentBuilderFactory

/**
 * Deterministic contract tests for Android's network_security_config.xml and AndroidManifest.xml.
 * Ensures global cleartext traffic stays disabled while device-local loopback HTTP remains
 * explicitly allowlisted for AndroidStagedExportServer and local loopback proxies.
 */
class NetworkSecurityConfigContractTest {

    companion object {
        private const val ANDROID_NS = "http://schemas.android.com/apk/res/android"
        private val EXPECTED_CLEARTEXT_DOMAINS = setOf("127.0.0.1", "localhost")
    }

    @Test
    fun baseConfigDeniesGlobalCleartextAndTrustsSystemCertificates() {
        val doc = parseXml(File(locateAndroidAppMainDir(), "res/xml/network_security_config.xml"))
        assertEquals("network-security-config", doc.documentElement.tagName)

        val baseConfigs = childElementsByTag(doc.documentElement, "base-config")
        assertEquals("Expected exactly one <base-config> element", 1, baseConfigs.size)

        val baseConfig = baseConfigs[0]
        assertEquals(
            "<base-config> must deny global cleartext HTTP traffic",
            "false",
            baseConfig.getAttribute("cleartextTrafficPermitted"),
        )

        val trustAnchors = childElementsByTag(baseConfig, "trust-anchors")
        assertTrue("Expected <trust-anchors> inside <base-config>", trustAnchors.isNotEmpty())
        val certSources = trustAnchors
            .flatMap { childElementsByTag(it, "certificates") }
            .map { it.getAttribute("src") }
            .toSet()
        assertTrue("Expected system CA trust anchor in <base-config>", certSources.contains("system"))
    }

    @Test
    fun cleartextDomainAllowlistCoversOnlyExplicitLoopbackHosts() {
        val doc = parseXml(File(locateAndroidAppMainDir(), "res/xml/network_security_config.xml"))
        val domainConfigs = childElementsByTag(doc.documentElement, "domain-config")

        val cleartextDomains = LinkedHashSet<String>()
        for (config in domainConfigs) {
            if (config.getAttribute("cleartextTrafficPermitted") != "true") {
                continue
            }
            val domains = childElementsByTag(config, "domain")
            assertTrue("Cleartext <domain-config> must declare at least one <domain>", domains.isNotEmpty())
            for (domainEl in domains) {
                val host = domainEl.textContent?.trim().orEmpty()
                assertFalse("Cleartext <domain> entry must not be blank", host.isEmpty())
                assertEquals(
                    "Loopback cleartext domain '$host' must set includeSubdomains=\"false\"",
                    "false",
                    domainEl.getAttribute("includeSubdomains"),
                )
                assertTrue(
                    "Unexpected cleartext domain '$host'; only $EXPECTED_CLEARTEXT_DOMAINS are permitted",
                    EXPECTED_CLEARTEXT_DOMAINS.contains(host),
                )
                cleartextDomains.add(host)
            }
        }

        assertEquals(
            "Cleartext <domain-config> must allowlist 127.0.0.1 and localhost for local loopback proxy/export",
            EXPECTED_CLEARTEXT_DOMAINS,
            cleartextDomains,
        )
    }

    @Test
    fun androidManifestBindsNetworkSecurityConfigAndDoesNotEnableGlobalCleartext() {
        val doc = parseXml(File(locateAndroidAppMainDir(), "AndroidManifest.xml"))
        val applications = childElementsByTag(doc.documentElement, "application")
        assertEquals("Expected exactly one <application> element in AndroidManifest.xml", 1, applications.size)

        val app = applications[0]
        assertEquals(
            "AndroidManifest.xml <application> must bind @xml/network_security_config",
            "@xml/network_security_config",
            app.getAttributeNS(ANDROID_NS, "networkSecurityConfig"),
        )

        val usesCleartext = app.getAttributeNS(ANDROID_NS, "usesCleartextTraffic")
        assertNotEquals(
            "AndroidManifest.xml <application> must not enable android:usesCleartextTraffic=\"true\"",
            "true",
            usesCleartext.lowercase(),
        )
    }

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
