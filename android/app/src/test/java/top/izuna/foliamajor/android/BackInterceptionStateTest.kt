package top.izuna.foliamajor.android

// 覆盖预测性返回状态控制器（默认值、启停切换、去重、WebView 重载复位）与插件方法桥接的纯 Kotlin JVM 单元测试。
import com.getcapacitor.JSObject
import com.getcapacitor.PluginCall
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.atomic.AtomicInteger

class BackInterceptionStateTest {

    private class ImmediatePluginCall(
        methodName: String,
        data: JSObject = JSObject(),
    ) : PluginCall(null, "FoliaAndroid", "cb-back-state", methodName, data) {
        val resolveCount = AtomicInteger(0)

        override fun resolve() {
            resolveCount.incrementAndGet()
        }

        override fun resolve(data: JSObject?) {
            resolveCount.incrementAndGet()
        }
    }

    @Test
    fun controllerDefaultsToDisabledDeduplicatesAndResetsOnReload() {
        val controller = BackInterceptionStateController()
        assertFalse("Root state must default to disabled for predictive back preview", controller.isEnabled)

        // Setting false when already false is a no-op (deduplicated).
        assertFalse(controller.setEnabled(false))
        assertFalse(controller.isEnabled)

        // Transition false -> true notifies caller.
        assertTrue(controller.setEnabled(true))
        assertTrue(controller.isEnabled)

        // Repeated true is deduplicated.
        assertFalse(controller.setEnabled(true))
        assertTrue(controller.isEnabled)

        // WebView reload resets enabled -> false and reports state change.
        assertTrue(controller.resetForPageReload())
        assertFalse(controller.isEnabled)

        // Reload reset when already false is a no-op.
        assertFalse(controller.resetForPageReload())
        assertFalse(controller.isEnabled)
    }

    @Test
    fun controllerTransitionsTrueToFalseAndBackCleanly() {
        val controller = BackInterceptionStateController()
        assertTrue(controller.setEnabled(true))
        assertTrue(controller.setEnabled(false))
        assertFalse(controller.isEnabled)
        assertFalse(controller.setEnabled(false))
        assertTrue(controller.setEnabled(true))
        assertTrue(controller.isEnabled)
    }

    @Test
    fun pluginSetBackInterceptionEnabledRoutesBooleanPayload() {
        val recorded = mutableListOf<Boolean>()
        val plugin = FoliaAndroidPlugin().apply {
            setBackInterceptionEnabledOverride = { enabled -> recorded.add(enabled) }
        }

        val callTrue = ImmediatePluginCall(
            "setBackInterceptionEnabled",
            JSObject().apply { put("enabled", true) },
        )
        plugin.setBackInterceptionEnabled(callTrue)
        assertEquals(1, callTrue.resolveCount.get())

        val callFalse = ImmediatePluginCall(
            "setBackInterceptionEnabled",
            JSObject().apply { put("enabled", false) },
        )
        plugin.setBackInterceptionEnabled(callFalse)
        assertEquals(1, callFalse.resolveCount.get())

        // Missing key defaults safely to false.
        val callDefault = ImmediatePluginCall("setBackInterceptionEnabled")
        plugin.setBackInterceptionEnabled(callDefault)
        assertEquals(1, callDefault.resolveCount.get())

        assertEquals(listOf(true, false, false), recorded)

        plugin.aiExecutor.shutdownNow()
        plugin.pluginIoExecutor.shutdownNow()
        plugin.stagedExportExecutor.shutdownNow()
    }
}
