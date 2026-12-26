package top.izuna.foliamajor.android

import android.content.Intent
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Basic instrumentation contract test verifying the target application identity,
 * resources, and launcher entry activity match the configured Android build.
 */
@RunWith(AndroidJUnit4::class)
class AppContextContractInstrumentedTest {

    @Test
    fun targetContextMatchesConfiguredApplicationIdAndLauncherContract() {
        val appContext = InstrumentationRegistry.getInstrumentation().targetContext

        assertEquals("top.izuna.foliamajor.android", BuildConfig.APPLICATION_ID)
        assertEquals(BuildConfig.APPLICATION_ID, appContext.packageName)

        val appName = appContext.getString(R.string.app_name).trim()
        assertFalse("Expected non-empty app_name string resource", appName.isEmpty())

        val launchIntent = Intent(appContext, MainActivity::class.java)
        val resolvedActivity = appContext.packageManager.resolveActivity(launchIntent, 0)
        assertNotNull("Expected MainActivity to be registered in AndroidManifest", resolvedActivity)
    }
}
