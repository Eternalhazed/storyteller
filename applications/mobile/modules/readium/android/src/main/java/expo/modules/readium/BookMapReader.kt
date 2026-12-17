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
import java.io.IOException
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.readium.r2.shared.publication.Publication

/** One edition at a time. Only files discovered inside that edition can be scanned. */
internal class BookMapReader {
    private val lock = Mutex()
    private var edition: Publication? = null
    private var images = emptyList<Map<String, Any>>()
    private val scans = mutableMapOf<String, Map<String, Any>>()

    suspend fun list(context: Context, bookUuid: String): List<Map<String, Any>> = lock.withLock {
        val publication = requireNotNull(BookService.getPublication(bookUuid))
        if (publication === edition && images.all { cachedFile(it).isFile }) return images
        val root = requireNotNull(BookService.publicationDirectory(bookUuid))
        val dir = cache(context)
        // Never reuse derived images or text across a replacement download or a book change.
        edition = null
        images = emptyList()
        scans.clear()
        dir.listFiles()?.forEach { it.delete() }
        images = findBookMaps(publication, root, context).mapNotNull { map ->
            val file = if (fitsMapPreview(map.width, map.height)) map.file else {
                val options = BitmapFactory.Options()
                var sample = 2
                while (!fitsMapPreview((map.width - 1) / sample + 1, (map.height - 1) / sample + 1)) {
                    sample *= 2
                }
                options.inSampleSize = sample
                val preview = BitmapFactory.decodeFile(map.file.path, options) ?: return@mapNotNull null
                try {
                    save(dir, preview)
                } finally {
                    preview.recycle()
                }
            }
            mapOf(
                "uri" to Uri.fromFile(file).toString(), "title" to map.title,
                "width" to map.width, "height" to map.height,
            )
        }
        edition = publication
        images
    }

    suspend fun scan(context: Context, uri: String): Map<String, Any> = lock.withLock {
        scans[uri]?.let { if (cachedFile(it).isFile) return it }
        val map = images.first { it["uri"] == uri }
        val source = requireNotNull(BitmapFactory.decodeFile(cachedFile(map).path))
        try {
            val image = enhanceMap(context, source)
            try {
                val labels = recognize(image)
                val display = Uri.fromFile(save(cache(context), image)).toString()
                mapOf("uri" to display, "labels" to labels).also { scans[uri] = it }
            } finally {
                image.recycle()
            }
        } finally {
            source.recycle()
        }
    }

    private fun cache(context: Context) = File(context.cacheDir, "book-maps").apply { mkdirs() }

    private fun cachedFile(record: Map<String, Any>): File =
        File(requireNotNull(Uri.parse(record.getValue("uri") as String).path))

    private fun save(dir: File, image: Bitmap): File {
        val file = File.createTempFile("map-", ".png", dir)
        file.outputStream().buffered().use {
            if (!image.compress(Bitmap.CompressFormat.PNG, 100, it)) throw IOException("Map could not be saved")
        }
        return file
    }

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
