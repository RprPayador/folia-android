package top.izuna.foliamajor.android

import android.content.ContextWrapper
import android.webkit.WebView
import org.junit.Assert.assertEquals
import org.junit.Test

// 验证 MainActivity.applyWebViewScrollbarPolicy 同时禁用原生垂直与水平滚动条的纯 JVM 单元测试。
class MainActivityWebViewScrollbarPolicyTest {

    @Suppress("UNCHECKED_CAST")
    private fun <T> allocateJvmStub(clazz: Class<T>): T {
        val unsafeClass = Class.forName("sun.misc.Unsafe")
        val theUnsafeField = unsafeClass.getDeclaredField("theUnsafe").apply { isAccessible = true }
        val unsafe = theUnsafeField.get(null)
        val allocateMethod = unsafeClass.getMethod("allocateInstance", Class::class.java)
        return allocateMethod.invoke(unsafe, clazz) as T
    }

    @Test
    fun applyWebViewScrollbarPolicyDisablesVerticalAndHorizontalScrollbars() {
        var verticalCalls = 0
        var horizontalCalls = 0
        var lastVerticalEnabled: Boolean? = null
        var lastHorizontalEnabled: Boolean? = null

        val recordingWebView = object : WebView(ContextWrapper(null)) {
            override fun setVerticalScrollBarEnabled(verticalScrollBarEnabled: Boolean) {
                verticalCalls += 1
                lastVerticalEnabled = verticalScrollBarEnabled
            }

            override fun setHorizontalScrollBarEnabled(horizontalScrollBarEnabled: Boolean) {
                horizontalCalls += 1
                lastHorizontalEnabled = horizontalScrollBarEnabled
            }
        }

        val activity = allocateJvmStub(MainActivity::class.java)
        activity.applyWebViewScrollbarPolicy(recordingWebView)

        assertEquals(1, verticalCalls)
        assertEquals(1, horizontalCalls)
        assertEquals(false, lastVerticalEnabled)
        assertEquals(false, lastHorizontalEnabled)
    }
}
