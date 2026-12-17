package expo.modules.readium

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import com.google.android.gms.tasks.Tasks
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import java.io.File
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

internal class BookMapReader {
    private val lock = Mutex()
    private var generation: File? = null
    private val scans = mutableMapOf<File, Map<String, Any>>()

    suspend fun scan(context: Context, uri: String): Map<String, Any> = lock.withLock {
        val parsed = Uri.parse(uri)
        require(parsed.scheme == "file" && parsed.authority.isNullOrEmpty())
        val root = File(context.filesDir.canonicalFile, "books/maps")
        val file = File(requireNotNull(parsed.path)).canonicalFile
        require(file.path.startsWith(root.path + File.separator) && file.isFile)

        // Refreshes publish immutable directories. Keep labels for just the current one.
        if (generation != file.parentFile) {
            scans.clear()
            generation = file.parentFile
        }
        scans[file]?.let { return it }
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(file.path, bounds)
        require(fitsMapPreview(bounds.outWidth, bounds.outHeight))
        val image = requireNotNull(BitmapFactory.decodeFile(file.path))
        try {
            mapOf("labels" to recognize(image)).also { scans[file] = it }
        } finally {
            image.recycle()
        }
    }

    private fun fitsMapPreview(w: Int, h: Int): Boolean =
        w in 1..4096 && h in 1..4096 && w.toLong() * h <= 8_000_000

    private fun recognize(image: Bitmap): List<Map<String, Any>> {
        val reader = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS)
        val text = try {
            Tasks.await(reader.process(InputImage.fromBitmap(image, 0)))
        } finally {
            reader.close()
        }
        return text.textBlocks.flatMap { block ->
            block.lines.mapNotNull { line ->
                val bounds = line.boundingBox ?: return@mapNotNull null
                if (!bounds.intersect(0, 0, image.width, image.height) || line.text.isBlank()) return@mapNotNull null
                mapOf(
                    "text" to line.text,
                    "x" to bounds.left.toDouble() / image.width,
                    "y" to bounds.top.toDouble() / image.height,
                    "width" to bounds.width().toDouble() / image.width,
                    "height" to bounds.height().toDouble() / image.height,
                )
            }
        }
    }
}
