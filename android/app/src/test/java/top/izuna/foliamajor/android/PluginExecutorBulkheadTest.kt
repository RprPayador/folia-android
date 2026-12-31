package top.izuna.foliamajor.android

import com.getcapacitor.JSObject
import com.getcapacitor.PluginCall
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Locale
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import kotlin.math.ceil

// 原生插件线程池弹性扩容、网络/I/O 舱壁隔离、生命周期销毁拒绝与并发基准回归测试。
class PluginExecutorBulkheadTest {

    private class CapturingCall(methodName: String) : PluginCall(null, "FoliaAndroid", "cb-$methodName", methodName, JSObject()) {
        val rejectCount = AtomicInteger(0)
        val rejectedMessage = AtomicReference<String?>()

        override fun resolve() = Unit
        override fun resolve(data: JSObject?) = Unit

        override fun reject(msg: String?) {
            rejectCount.incrementAndGet()
            rejectedMessage.set(msg)
        }

        override fun reject(msg: String?, code: String?) = reject(msg)
        override fun reject(msg: String?, ex: Exception?) = reject(msg)
        override fun reject(msg: String?, code: String?, ex: Exception?) = reject(msg)
    }

    private fun percentile(sorted: List<Double>, p: Double): Double {
        if (sorted.isEmpty()) return 0.0
        val index = (ceil(p * sorted.size).toInt() - 1).coerceIn(0, sorted.lastIndex)
        return sorted[index]
    }

    private fun assertExecutorScalesImmediatelyToMax(
        name: String,
        executor: ThreadPoolExecutor,
        expectedMaxPoolSize: Int,
        expectedQueueCapacity: Int,
    ) {
        val allEntered = CountDownLatch(expectedMaxPoolSize)
        val release = CountDownLatch(1)
        val done = CountDownLatch(expectedMaxPoolSize)
        try {
            repeat(expectedMaxPoolSize) {
                executor.execute {
                    allEntered.countDown()
                    release.await(5, TimeUnit.SECONDS)
                    done.countDown()
                }
            }
            assertTrue(
                "$name must immediately scale to $expectedMaxPoolSize concurrent workers without filling queue",
                allEntered.await(2, TimeUnit.SECONDS),
            )
            assertEquals(expectedMaxPoolSize, executor.activeCount)
            assertEquals(expectedQueueCapacity, executor.queue.remainingCapacity() + executor.queue.size)
        } finally {
            release.countDown()
            assertTrue("$name tasks did not finish", done.await(5, TimeUnit.SECONDS))
        }
    }

    @Test
    fun allPluginExecutorsScaleImmediatelyToMaxPoolSizeWithBoundedQueues() {
        val plugin = FoliaAndroidPlugin()
        try {
            assertExecutorScalesImmediatelyToMax("aiExecutor", plugin.aiExecutor, 4, 64)
            assertExecutorScalesImmediatelyToMax("sourceNetworkExecutor", plugin.sourceNetworkExecutor, 4, 64)
            assertExecutorScalesImmediatelyToMax("pluginIoExecutor", plugin.pluginIoExecutor, 4, 64)
            assertExecutorScalesImmediatelyToMax("heavyIoExecutor", plugin.heavyIoExecutor, 2, 32)
        } finally {
            plugin.handleOnDestroy()
        }
    }

    @Test
    fun createBoundedExecutorRespectsConcurrencyCapsAndBoundedQueueBackpressure() {
        val stagingLike = FoliaAndroidPlugin.createBoundedExecutor(
            namePrefix = "test-staging",
            corePoolSize = 1,
            maxPoolSize = 2,
            queueCapacity = 2,
        )
        val cleanupLike = FoliaAndroidPlugin.createBoundedExecutor(
            namePrefix = "test-cleanup",
            corePoolSize = 1,
            maxPoolSize = 1,
            queueCapacity = 1,
        )
        val release = CountDownLatch(1)
        try {
            // stagingLike: max 2 concurrent workers + 2 queued; 5th task must be rejected.
            val stagingEntered = CountDownLatch(2)
            repeat(4) {
                stagingLike.execute {
                    stagingEntered.countDown()
                    release.await(5, TimeUnit.SECONDS)
                }
            }
            assertTrue(stagingEntered.await(2, TimeUnit.SECONDS))
            assertEquals(2, stagingLike.activeCount)
            var stagingRejected = false
            try {
                stagingLike.execute {}
            } catch (_: RejectedExecutionException) {
                stagingRejected = true
            }
            assertTrue("Expected bounded queue backpressure on stagingLike executor", stagingRejected)

            // cleanupLike: max 1 concurrent worker + 1 queued; 3rd task must be rejected.
            val cleanupEntered = CountDownLatch(1)
            repeat(2) {
                cleanupLike.execute {
                    cleanupEntered.countDown()
                    release.await(5, TimeUnit.SECONDS)
                }
            }
            assertTrue(cleanupEntered.await(2, TimeUnit.SECONDS))
            assertEquals(1, cleanupLike.activeCount)
            var cleanupRejected = false
            try {
                cleanupLike.execute {}
            } catch (_: RejectedExecutionException) {
                cleanupRejected = true
            }
            assertTrue("Expected bounded queue backpressure on cleanupLike executor", cleanupRejected)
        } finally {
            release.countDown()
            stagingLike.shutdownNow()
            cleanupLike.shutdownNow()
        }
    }

    @Test
    fun saturatedAiExecutorDoesNotBlockSourceNetworkTasks() {
        val plugin = FoliaAndroidPlugin()
        val aiEntered = CountDownLatch(4)
        val aiDone = CountDownLatch(4)
        try {
            repeat(4) {
                assertTrue(
                    plugin.submitNetworkTask {
                        aiEntered.countDown()
                        Thread.sleep(500L)
                        aiDone.countDown()
                    },
                )
            }
            assertTrue("All 4 AI slots must be occupied concurrently", aiEntered.await(2, TimeUnit.SECONDS))

            val sourceThreads = CopyOnWriteArrayList<String>()
            val sourceDone = CountDownLatch(4)
            val startNs = System.nanoTime()
            repeat(4) {
                assertTrue(
                    plugin.submitSourceNetworkTask {
                        sourceThreads.add(Thread.currentThread().name)
                        Thread.sleep(10L)
                        sourceDone.countDown()
                    },
                )
            }
            assertTrue("All 4 source network tasks must finish promptly", sourceDone.await(1, TimeUnit.SECONDS))
            val elapsedMs = (System.nanoTime() - startNs) / 1_000_000.0
            assertTrue("Expected source network batch to finish within 100ms, was ${elapsedMs}ms", elapsedMs < 100.0)
            assertEquals(4, sourceThreads.size)
            assertTrue(
                "All source tasks must run on folia-plugin-source-net- threads (was $sourceThreads)",
                sourceThreads.all { it.startsWith("folia-plugin-source-net-") },
            )
            assertTrue(aiDone.await(5, TimeUnit.SECONDS))
        } finally {
            plugin.handleOnDestroy()
        }
    }

    @Test
    fun saturatedHeavyIoExecutorDoesNotBlockLightweightPluginIoTasks() {
        val plugin = FoliaAndroidPlugin()
        val heavyEntered = CountDownLatch(2)
        val heavyDone = CountDownLatch(2)
        try {
            repeat(2) {
                assertTrue(
                    plugin.submitHeavyIoTask {
                        heavyEntered.countDown()
                        Thread.sleep(500L)
                        heavyDone.countDown()
                    },
                )
            }
            assertTrue("Both heavy IO slots must be occupied concurrently", heavyEntered.await(2, TimeUnit.SECONDS))

            val lightThreads = CopyOnWriteArrayList<String>()
            val lightDone = CountDownLatch(4)
            val startNs = System.nanoTime()
            repeat(4) {
                assertTrue(
                    plugin.submitIoTask {
                        lightThreads.add(Thread.currentThread().name)
                        Thread.sleep(10L)
                        lightDone.countDown()
                    },
                )
            }
            assertTrue("All 4 lightweight IO tasks must finish promptly", lightDone.await(1, TimeUnit.SECONDS))
            val elapsedMs = (System.nanoTime() - startNs) / 1_000_000.0
            assertTrue("Expected lightweight IO batch to finish within 100ms, was ${elapsedMs}ms", elapsedMs < 100.0)
            assertEquals(4, lightThreads.size)
            assertTrue(
                "All light IO tasks must run on folia-plugin-io- threads (was $lightThreads)",
                lightThreads.all { it.startsWith("folia-plugin-io-") },
            )
            assertTrue(heavyDone.await(5, TimeUnit.SECONDS))
        } finally {
            plugin.handleOnDestroy()
        }
    }

    @Test
    fun handleOnDestroyShutsDownAllBulkheadExecutorsAndSafelyRejectsSubmissions() {
        val plugin = FoliaAndroidPlugin()
        plugin.handleOnDestroy()

        assertTrue(plugin.aiExecutor.isShutdown)
        assertTrue(plugin.sourceNetworkExecutor.isShutdown)
        assertTrue(plugin.pluginIoExecutor.isShutdown)
        assertTrue(plugin.heavyIoExecutor.isShutdown)
        assertTrue(plugin.stagedExportExecutor.isShutdown)

        val aiCall = CapturingCall("aiHttpRequest")
        assertFalse(plugin.submitNetworkTask(aiCall, "AI destroyed") {})
        assertEquals(1, aiCall.rejectCount.get())
        assertEquals("AI destroyed", aiCall.rejectedMessage.get())

        val sourceCall = CapturingCall("sourceHttpRequest")
        assertFalse(plugin.submitSourceNetworkTask(sourceCall, "Source destroyed") {})
        assertEquals(1, sourceCall.rejectCount.get())
        assertEquals("Source destroyed", sourceCall.rejectedMessage.get())

        val ioCall = CapturingCall("getAppInfo")
        assertFalse(plugin.submitIoTask(ioCall, "IO destroyed") {})
        assertEquals(1, ioCall.rejectCount.get())
        assertEquals("IO destroyed", ioCall.rejectedMessage.get())

        val heavyCall = CapturingCall("scanLocalDirectory")
        assertFalse(plugin.submitHeavyIoTask(heavyCall, "Heavy IO destroyed") {})
        assertEquals(1, heavyCall.rejectCount.get())
        assertEquals("Heavy IO destroyed", heavyCall.rejectedMessage.get())

        val bgRejected = AtomicInteger(0)
        assertFalse(plugin.submitBackgroundTask(onRejected = { bgRejected.incrementAndGet() }) {})
        assertEquals(1, bgRejected.get())

        val exportRejected = AtomicInteger(0)
        assertFalse(plugin.submitStagedExportTask(onRejected = { exportRejected.incrementAndGet() }) {})
        assertEquals(1, exportRejected.get())
    }

    @Test
    fun benchmarkScenarioASlowAiDoesNotQueueSourceNetworkRequests() {
        val plugin = FoliaAndroidPlugin()
        try {
            val aiStarted = CountDownLatch(2)
            val aiDone = CountDownLatch(2)
            repeat(2) {
                assertTrue(
                    plugin.submitNetworkTask {
                        aiStarted.countDown()
                        Thread.sleep(600L)
                        aiDone.countDown()
                    },
                )
            }
            assertTrue(aiStarted.await(5, TimeUnit.SECONDS))

            val sourceWaitsMs = CopyOnWriteArrayList<Double>()
            val sourceDone = CountDownLatch(4)
            repeat(4) {
                val submittedNs = System.nanoTime()
                assertTrue(
                    plugin.submitSourceNetworkTask {
                        sourceWaitsMs.add((System.nanoTime() - submittedNs) / 1_000_000.0)
                        Thread.sleep(20L)
                        sourceDone.countDown()
                    },
                )
            }
            assertTrue(sourceDone.await(5, TimeUnit.SECONDS))
            val sortedA = sourceWaitsMs.sorted()
            val p95A = percentile(sortedA, 0.95)
            val maxA = sortedA.maxOrNull() ?: 0.0
            println(
                String.format(
                    Locale.US,
                    "POST_FIX_SCENARIO_A waitsMs=%s p95=%.2fms max=%.2fms",
                    sortedA.map { String.format(Locale.US, "%.2f", it) },
                    p95A,
                    maxA,
                ),
            )
            assertTrue("Scenario A source queue wait max must stay far below slow AI duration (was ${maxA}ms)", maxA < 100.0)
            assertTrue(aiDone.await(5, TimeUnit.SECONDS))
        } finally {
            plugin.handleOnDestroy()
        }
    }

    @Test
    fun benchmarkScenarioBHeavyIoDoesNotQueueLightweightIoRequests() {
        val plugin = FoliaAndroidPlugin()
        try {
            val heavyStarted = CountDownLatch(2)
            val heavyDone = CountDownLatch(2)
            repeat(2) {
                assertTrue(
                    plugin.submitBackgroundTask {
                        heavyStarted.countDown()
                        Thread.sleep(600L)
                        heavyDone.countDown()
                    },
                )
            }
            assertTrue(heavyStarted.await(5, TimeUnit.SECONDS))

            val lightWaitsMs = CopyOnWriteArrayList<Double>()
            val lightDone = CountDownLatch(4)
            repeat(4) {
                val submittedNs = System.nanoTime()
                assertTrue(
                    plugin.submitIoTask {
                        lightWaitsMs.add((System.nanoTime() - submittedNs) / 1_000_000.0)
                        Thread.sleep(10L)
                        lightDone.countDown()
                    },
                )
            }
            assertTrue(lightDone.await(5, TimeUnit.SECONDS))
            val sortedB = lightWaitsMs.sorted()
            val p95B = percentile(sortedB, 0.95)
            val maxB = sortedB.maxOrNull() ?: 0.0
            println(
                String.format(
                    Locale.US,
                    "POST_FIX_SCENARIO_B waitsMs=%s p95=%.2fms max=%.2fms",
                    sortedB.map { String.format(Locale.US, "%.2f", it) },
                    p95B,
                    maxB,
                ),
            )
            assertTrue("Scenario B light IO queue wait max must stay far below heavy task duration (was ${maxB}ms)", maxB < 100.0)
            assertTrue(heavyDone.await(5, TimeUnit.SECONDS))
        } finally {
            plugin.handleOnDestroy()
        }
    }
}
