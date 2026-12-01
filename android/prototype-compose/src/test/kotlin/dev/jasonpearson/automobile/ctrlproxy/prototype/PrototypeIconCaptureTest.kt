package dev.jasonpearson.automobile.ctrlproxy.prototype

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withTimeoutOrNull
import org.junit.Assert.*
import org.junit.Test

class PrototypeIconCaptureTest {
  private class CountingFrames(private val stall: Boolean = false) : PrototypeFrameWaiter {
    var framesWaited = 0

    override suspend fun awaitFrames(count: Int) {
      framesWaited += count
      if (stall) awaitCancellation()
    }
  }

  private suspend fun withLoop(block: suspend () -> Unit) {
    val owner = Any()
    PrototypeIconCapture.registerLoop(owner)
    try {
      block()
    } finally {
      PrototypeIconCapture.releaseLoop(owner)
    }
  }

  @Test
  fun `capture confirms frames at rest and always releases on failure`() = runBlocking {
    val owner = Any()
    PrototypeIconCapture.registerLoop(owner)
    var frames = 0
    val waiter = PrototypeFrameWaiter { count ->
      assertTrue(PrototypeIconCapture.held.value)
      frames += count
    }
    val result =
      PrototypeIconCapture.atRest(waiter) {
        assertTrue(PrototypeIconCapture.held.value)
        42
      }
    assertEquals(42, result)
    assertEquals(2, frames)
    assertFalse(PrototypeIconCapture.held.value)
    val failure = runCatching {
      PrototypeIconCapture.atRest(waiter) { error("capture failed") }
    }
      .exceptionOrNull()
    assertEquals("capture failed", failure?.message)
    PrototypeIconCapture.releaseLoop(owner)
    assertFalse(PrototypeIconCapture.held.value)
  }

  @Test
  fun `without loops a capture waits for no frames and takes no lock`() = runTest {
    val frames = CountingFrames()
    val firstEntered = CompletableDeferred<Unit>()
    val release = CompletableDeferred<Unit>()
    val first = async {
      PrototypeIconCapture.atRest(frames) {
        firstEntered.complete(Unit)
        release.await()
        1
      }
    }
    firstEntered.await()

    // The first capture is still running; a lock would keep the second out.
    val second = PrototypeIconCapture.atRest(frames) { 2 }

    assertEquals(2, second)
    release.complete(Unit)
    assertEquals(1, first.await())
    assertEquals(0, frames.framesWaited)
    assertFalse(PrototypeIconCapture.held.value)
  }

  @Test
  fun `loops that end while a capture waits for the lock skip the frame wait`() = runTest {
    val frames = CountingFrames()
    val owner = Any()
    PrototypeIconCapture.registerLoop(owner)
    val holding = CompletableDeferred<Unit>()
    val release = CompletableDeferred<Unit>()
    val first = async {
      PrototypeIconCapture.atRest(frames) {
        holding.complete(Unit)
        release.await()
      }
    }
    holding.await()
    val second = async { PrototypeIconCapture.atRest(frames) { "done" } }
    testScheduler.runCurrent()
    val framesForFirst = frames.framesWaited

    PrototypeIconCapture.releaseLoop(owner)
    release.complete(Unit)
    first.await()

    assertEquals("done", second.await())
    assertEquals(framesForFirst, frames.framesWaited)
  }

  @Test
  fun `a deadline on the lock wait cancels that capture and leaves the holder alone`() = runTest {
    val frames = CountingFrames()
    withLoop {
      val holding = CompletableDeferred<Unit>()
      val release = CompletableDeferred<Unit>()
      val holder = async {
        PrototypeIconCapture.atRest(frames) {
          holding.complete(Unit)
          release.await()
          "held"
        }
      }
      holding.await()

      val waiter = withTimeoutOrNull(2_500) { PrototypeIconCapture.atRest(frames) { "never" } }

      assertNull(waiter)
      assertEquals(2_500, currentTime)
      assertTrue(PrototypeIconCapture.held.value)
      release.complete(Unit)
      assertEquals("held", holder.await())
      assertFalse(PrototypeIconCapture.held.value)
      assertEquals("after", PrototypeIconCapture.atRest(frames) { "after" })
    }
  }

  @Test
  fun `a deadline on a stalled frame wait releases the lock and the hold`() = runTest {
    withLoop {
      val stalled = CountingFrames(stall = true)

      val result = withTimeoutOrNull(2_500) { PrototypeIconCapture.atRest(stalled) { "never" } }

      assertNull(result)
      assertEquals(2_500, currentTime)
      assertEquals(2, stalled.framesWaited)
      assertFalse(PrototypeIconCapture.held.value)
      assertEquals("next", PrototypeIconCapture.atRest(CountingFrames()) { "next" })
    }
  }
}
