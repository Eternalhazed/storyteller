package expo.modules.readium

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Rect
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.exp

// TinyCLIP ViT-40M/32 (MIT) image encoder, int8. map-prompts.bin holds L2-normalized
// text embeddings for the lines of map-prompts.txt: the first MAP_PROMPTS describe
// maps, the rest common book art and charts.
private const val SIZE = 224
private const val DIM = 512
private const val PROMPTS = 39
private const val MAP_PROMPTS = 10
private const val LOGIT_SCALE = 50f
private val MEAN = floatArrayOf(0.48145466f, 0.4578275f, 0.40821073f)
private val STD = floatArrayOf(0.26862954f, 0.26130258f, 0.27577711f)

/** Zero-shot "is this a map?" for book illustrations that carry no map label. */
internal class MapClassifier(context: Context) : AutoCloseable {
    private val env = OrtEnvironment.getEnvironment()
    private val session = OrtSession.SessionOptions().use { options ->
        options.setIntraOpNumThreads(2)
        env.createSession(context.assets.open("book-maps/map-classifier.onnx").use { it.readBytes() }, options)
    }
    private val prompts = context.assets.open("book-maps/map-prompts.bin").use { stream ->
        val bytes = stream.readBytes()
        check(bytes.size == PROMPTS * DIM * 4) { "Unexpected prompt table" }
        FloatArray(PROMPTS * DIM).also { ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN).asFloatBuffer().get(it) }
    }
    private val input = ByteBuffer.allocateDirect(3 * SIZE * SIZE * 4).order(ByteOrder.nativeOrder()).asFloatBuffer()
    private val pixels = IntArray(SIZE * SIZE)
    private val frame = Bitmap.createBitmap(SIZE, SIZE, Bitmap.Config.ARGB_8888)
    private val canvas = Canvas(frame)
    private val paint = Paint(Paint.FILTER_BITMAP_FLAG)

    /** Probability mass on the map prompts, or null if the image can't be decoded. */
    fun mapProbability(file: File, width: Int, height: Int): Float? {
        var sample = 1
        while (minOf(width, height) / (sample * 2) >= SIZE) sample *= 2
        val source = BitmapFactory.decodeFile(file.path, BitmapFactory.Options().apply { inSampleSize = sample })
            ?: return null
        try {
            // CLIP's resize-shortest-side then center-crop, onto white for transparent art.
            val side = minOf(source.width, source.height)
            val left = (source.width - side) / 2
            val top = (source.height - side) / 2
            canvas.drawColor(Color.WHITE)
            canvas.drawBitmap(source, Rect(left, top, left + side, top + side), Rect(0, 0, SIZE, SIZE), paint)
        } finally {
            source.recycle()
        }
        frame.getPixels(pixels, 0, SIZE, 0, 0, SIZE, SIZE)
        val plane = SIZE * SIZE
        for (i in 0 until plane) {
            val color = pixels[i]
            input.put(i, (Color.red(color) / 255f - MEAN[0]) / STD[0])
            input.put(plane + i, (Color.green(color) / 255f - MEAN[1]) / STD[1])
            input.put(2 * plane + i, (Color.blue(color) / 255f - MEAN[2]) / STD[2])
        }
        val embedding = OnnxTensor.createTensor(env, input, longArrayOf(1, 3, SIZE.toLong(), SIZE.toLong())).use { tensor ->
            session.run(mapOf("pixel_values" to tensor)).use { result ->
                @Suppress("UNCHECKED_CAST")
                (result[0].value as Array<FloatArray>)[0]
            }
        }
        var norm = 0f
        for (v in embedding) norm += v * v
        norm = kotlin.math.sqrt(norm).coerceAtLeast(1e-6f)
        val logits = FloatArray(PROMPTS) { p ->
            var dot = 0f
            for (d in 0 until DIM) dot += prompts[p * DIM + d] * embedding[d]
            LOGIT_SCALE * dot / norm
        }
        val max = logits.max()
        var total = 0f
        var maps = 0f
        for (p in 0 until PROMPTS) {
            val e = exp(logits[p] - max)
            total += e
            if (p < MAP_PROMPTS) maps += e
        }
        return maps / total
    }

    override fun close() {
        frame.recycle()
        session.close()
    }
}
