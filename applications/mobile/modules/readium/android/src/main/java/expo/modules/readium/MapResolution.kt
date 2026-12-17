package expo.modules.readium

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorMatrixColorFilter
import android.graphics.Paint
import android.graphics.Rect
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

// ONNX Model Zoo, sub_pixel_cnn_2016: 224² luminance in, 672² out. Discard the
// receptive-field border on each tile so roads and type join without seams.
private const val TILE = 224
private const val BORDER = 8
private const val STEP = TILE - 2 * BORDER
private const val OUTPUT = TILE * 3

internal fun fitsMapPreview(w: Int, h: Int): Boolean =
    w in 1..4096 && h in 1..4096 && w.toLong() * h <= 8_000_000

private fun luminance(color: Int): Int =
    (77 * Color.red(color) + 150 * Color.green(color) + 29 * Color.blue(color) + 128) shr 8

private fun floatBuffer(count: Int) =
    ByteBuffer.allocateDirect(count * 4).order(ByteOrder.nativeOrder()).asFloatBuffer()

internal suspend fun enhanceMap(context: Context, source: Bitmap): Bitmap {
    val w = source.width
    val h = source.height
    val scale = when {
        fitsMapPreview(w * 3, h * 3) -> 3
        fitsMapPreview(w * 2, h * 2) -> 2
        // Already near the memory ceiling: lift ink contrast without enlarging.
        else -> {
            val result = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
            val ink = Paint().apply {
                colorFilter = ColorMatrixColorFilter(floatArrayOf(
                    1.12f, 0f, 0f, 0f, -18f,
                    0f, 1.12f, 0f, 0f, -18f,
                    0f, 0f, 1.12f, 0f, -18f,
                    0f, 0f, 0f, 1f, 0f,
                ))
            }
            Canvas(result).drawBitmap(source, 0f, 0f, ink)
            return result
        }
    }
    val model = context.assets.open("book-maps/super-resolution-10.onnx").use { it.readBytes() }
    val env = OrtEnvironment.getEnvironment()
    val input = floatBuffer(TILE * TILE)
    val output = floatBuffer(OUTPUT * OUTPUT)
    val tile = IntArray(TILE * TILE)
    val row = IntArray(STEP * scale)
    val enhanced = Bitmap.createBitmap(w * scale, h * scale, Bitmap.Config.ARGB_8888)
    Canvas(enhanced).drawBitmap(source, null, Rect(0, 0, enhanced.width, enhanced.height), Paint(Paint.FILTER_BITMAP_FLAG))
    val session = OrtSession.SessionOptions().use { options ->
        options.setIntraOpNumThreads(2)
        options.setInterOpNumThreads(1)
        env.createSession(model, options)
    }
    session.use {
        val inputTensor = OnnxTensor.createTensor(env, input, longArrayOf(1, 1, TILE.toLong(), TILE.toLong()))
        inputTensor.use {
            val outputTensor = OnnxTensor.createTensor(env, output, longArrayOf(1, 1, OUTPUT.toLong(), OUTPUT.toLong()))
            outputTensor.use {
                val feeds = mapOf("input" to inputTensor)
                val results = mapOf("output" to outputTensor)
                for (y in 0 until h step STEP) for (x in 0 until w step STEP) {
                    currentCoroutineContext().ensureActive()
                    val left = maxOf(0, x - BORDER)
                    val top = maxOf(0, y - BORDER)
                    val width = minOf(w, x + STEP + BORDER) - left
                    val height = minOf(h, y + STEP + BORDER) - top
                    source.getPixels(tile, 0, TILE, left, top, width, height)
                    for (j in 0 until TILE) {
                        val offset = (y - BORDER - top + j).coerceIn(0, height - 1) * TILE
                        for (i in 0 until TILE) {
                            val pixel = tile[offset + (x - BORDER - left + i).coerceIn(0, width - 1)]
                            input.put(j * TILE + i, luminance(pixel) / 255f)
                        }
                    }
                    session.run(feeds, results).close()
                    // Apply only the predicted brightness change. Keep the original
                    // chroma and alpha, including coloured annotations.
                    val count = minOf(STEP, w - x) * scale
                    for (j in 0 until minOf(STEP, h - y) * scale) {
                        val py = y * scale + j
                        enhanced.getPixels(row, 0, count, x * scale, py, count, 1)
                        val offset = (BORDER * 3 + j * 3 / scale) * OUTPUT + BORDER * 3
                        for (i in 0 until count) {
                            val color = row[i]
                            val delta = (output.get(offset + i * 3 / scale) * 255 + 0.5f).toInt() - luminance(color)
                            row[i] = Color.argb(
                                Color.alpha(color),
                                (Color.red(color) + delta).coerceIn(0, 255),
                                (Color.green(color) + delta).coerceIn(0, 255),
                                (Color.blue(color) + delta).coerceIn(0, 255),
                            )
                        }
                        enhanced.setPixels(row, 0, count, x * scale, py, count, 1)
                    }
                }
            }
        }
    }
    return enhanced
}
