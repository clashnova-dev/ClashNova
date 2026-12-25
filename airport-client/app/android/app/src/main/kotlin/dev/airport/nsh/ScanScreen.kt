package dev.airport.nsh

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.Dialog
import android.content.pm.ActivityInfo
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorFilter
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.SurfaceTexture
import android.graphics.Typeface
import android.graphics.drawable.Drawable
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.util.Size
import android.util.TypedValue
import android.view.Gravity
import android.view.Surface
import android.view.TextureView
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.ImageButton
import android.widget.LinearLayout
import android.widget.TextView
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.core.SurfaceRequest
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import com.google.mlkit.vision.barcode.BarcodeScanner
import com.google.mlkit.vision.barcode.BarcodeScannerOptions
import com.google.mlkit.vision.barcode.BarcodeScanning
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.common.InputImage
import java.util.concurrent.Executors
import kotlin.math.max
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/**
 * lan_scan_page.dart and scan_subscription_page.dart: a black app bar, the camera behind a 240dp
 * square and a hint at the bottom. Each code it reads goes to [onCode] until it is closed.
 */
internal class ScanScreen(
    private val activity: Activity,
    title: String,
    hint: String,
    private val denied: String,
    private val failed: String,
    private val onCode: (String) -> Unit,
    private val onClose: () -> Unit,
) {
    private val density = activity.resources.displayMetrics.density
    private fun dp(value: Float) = (value * density).toInt()

    private val camera = TextureView(activity)
    private val bar = LinearLayout(activity)
    private val body = FrameLayout(activity)
    private val caption = text(hint, 14f)
    private val root = LinearLayout(activity)

    private val owner = object : LifecycleOwner {
        val registry = LifecycleRegistry(this)
        override val lifecycle: Lifecycle get() = registry
    }
    private val analysisThread = Executors.newSingleThreadExecutor()
    private var provider: ProcessCameraProvider? = null
    private var reader: BarcodeScanner? = null
    private var last = ""
    private var window: Dialog? = null
    private var orientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
    var isOpen = false
        private set

    init {
        root.orientation = LinearLayout.VERTICAL
        root.setBackgroundColor(Color.BLACK)
        root.isClickable = true

        bar.orientation = LinearLayout.HORIZONTAL
        bar.gravity = Gravity.CENTER_VERTICAL
        val back = ImageButton(activity)
        back.setImageDrawable(BackArrow(dp(24f)))
        back.contentDescription = "Back"
        val ripple = TypedValue()
        activity.theme.resolveAttribute(android.R.attr.selectableItemBackgroundBorderless, ripple, true)
        back.setBackgroundResource(ripple.resourceId)
        back.setOnClickListener { close() }
        bar.addView(back, LinearLayout.LayoutParams(dp(56f), dp(56f)))
        val heading = text(title, 18f)
        heading.typeface = Typeface.DEFAULT_BOLD
        heading.letterSpacing = -0.1f / 18f
        heading.maxLines = 1
        bar.addView(heading, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
            marginStart = dp(16f)
            marginEnd = dp(16f)
        })

        val frame = View(activity)
        frame.background = GradientDrawable().apply {
            setStroke(dp(2f), Color.WHITE)
            cornerRadius = 8 * density
        }
        caption.gravity = Gravity.CENTER
        body.clipChildren = true
        body.addView(camera, FrameLayout.LayoutParams(-1, -1))
        body.addView(frame, FrameLayout.LayoutParams(dp(240f), dp(240f), Gravity.CENTER))
        body.addView(caption, FrameLayout.LayoutParams(-1, -2, Gravity.BOTTOM).apply {
            leftMargin = dp(24f)
            rightMargin = dp(24f)
        })

        root.addView(bar, LinearLayout.LayoutParams(-1, -2))
        root.addView(body, LinearLayout.LayoutParams(-1, 0, 1f))

        ViewCompat.setOnApplyWindowInsetsListener(root) { _, insets ->
            val system = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            bar.setPadding(system.left, system.top, system.right, 0)
            (caption.layoutParams as FrameLayout.LayoutParams).bottomMargin = dp(36f) + system.bottom
            caption.requestLayout()
            insets
        }
    }

    fun open(requests: Requests, scope: CoroutineScope) {
        isOpen = true
        show()
        // The preview is laid out for portrait.
        orientation = activity.requestedOrientation
        activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
        owner.registry.currentState = Lifecycle.State.RESUMED
        scope.launch {
            if (!requests.permission(Manifest.permission.CAMERA)) return@launch show(denied)
            if (isOpen) startCamera()
        }
    }

    /** A window of its own: the interface's dialogs are windows too, and a view would sit under them. */
    private fun show() {
        val dialog = Dialog(activity, android.R.style.Theme_Translucent_NoTitleBar)
        dialog.setContentView(root, ViewGroup.LayoutParams(-1, -1))
        // Back.
        dialog.setOnCancelListener { close() }
        val frame = dialog.window!!
        frame.setLayout(-1, -1)
        frame.setWindowAnimations(0)
        WindowCompat.setDecorFitsSystemWindows(frame, false)
        @Suppress("DEPRECATION")
        run {
            frame.statusBarColor = Color.TRANSPARENT
            frame.navigationBarColor = Color.TRANSPARENT
        }
        root.alpha = 0f
        dialog.show()
        window = dialog
        root.animate().alpha(1f).setDuration(200).start()
        root.requestApplyInsets()
        WindowCompat.getInsetsController(frame, root).run {
            isAppearanceLightStatusBars = false
            isAppearanceLightNavigationBars = false
        }
    }

    fun close(animate: Boolean = true) {
        if (!isOpen) return
        isOpen = false
        provider?.unbindAll()
        owner.registry.currentState = Lifecycle.State.DESTROYED
        reader?.close()
        analysisThread.shutdown()
        activity.requestedOrientation = orientation
        val shown = window
        window = null
        if (animate && shown?.isShowing == true) {
            root.animate().alpha(0f).setDuration(200).withEndAction { shown.dismiss() }.start()
        } else {
            shown?.dismiss()
        }
        onClose()
    }

    private fun startCamera() {
        val future = ProcessCameraProvider.getInstance(activity)
        future.addListener({
            if (!isOpen) return@addListener
            try {
                val cameras = future.get()
                provider = cameras
                reader = BarcodeScanning.getClient(
                    BarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).build(),
                )
                val preview = Preview.Builder().build()
                preview.setSurfaceProvider(ContextCompat.getMainExecutor(activity), ::provide)
                val analysis = ImageAnalysis.Builder()
                    .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                    .build()
                analysis.setAnalyzer(analysisThread, ::analyze)
                cameras.unbindAll()
                cameras.bindToLifecycle(owner, CameraSelector.DEFAULT_BACK_CAMERA, preview, analysis)
            } catch (e: Exception) {
                android.util.Log.w("scan", "camera: ${e.message}")
                show(failed)
            }
        }, ContextCompat.getMainExecutor(activity))
    }

    /** Hands the camera the TextureView's surface, once there is one. */
    private fun provide(request: SurfaceRequest) {
        val texture = camera.surfaceTexture
        if (texture != null) return provide(request, texture)
        camera.surfaceTextureListener = object : TextureView.SurfaceTextureListener {
            override fun onSurfaceTextureAvailable(surface: SurfaceTexture, width: Int, height: Int) = provide(request, surface)
            override fun onSurfaceTextureSizeChanged(surface: SurfaceTexture, width: Int, height: Int) = crop(request.resolution)
            override fun onSurfaceTextureDestroyed(surface: SurfaceTexture) = true
            override fun onSurfaceTextureUpdated(surface: SurfaceTexture) {}
        }
    }

    private fun provide(request: SurfaceRequest, texture: SurfaceTexture) {
        texture.setDefaultBufferSize(request.resolution.width, request.resolution.height)
        val surface = Surface(texture)
        request.provideSurface(surface, ContextCompat.getMainExecutor(activity)) { surface.release() }
        crop(request.resolution)
    }

    /** Fills the view and cuts what sticks out; the picture stands upright, so its sides swap. */
    private fun crop(resolution: Size) {
        val width = camera.width.toFloat()
        val height = camera.height.toFloat()
        if (width == 0f || height == 0f) {
            camera.post { if (camera.width > 0) crop(resolution) }
            return
        }
        val contentWidth = resolution.height.toFloat()
        val contentHeight = resolution.width.toFloat()
        val scale = max(width / contentWidth, height / contentHeight)
        camera.setTransform(Matrix().apply {
            setScale(contentWidth * scale / width, contentHeight * scale / height, width / 2, height / 2)
        })
    }

    @SuppressLint("UnsafeOptInUsageError")
    private fun analyze(frame: ImageProxy) {
        val image = frame.image
        val scanner = reader
        if (image == null || scanner == null) return frame.close()
        scanner.process(InputImage.fromMediaImage(image, frame.imageInfo.rotationDegrees))
            .addOnSuccessListener { codes ->
                // The camera reports a code on every frame.
                val code = codes.firstNotNullOfOrNull { it.rawValue }
                if (isOpen && code != null && code != last) {
                    last = code
                    onCode(code)
                }
            }
            .addOnCompleteListener { frame.close() }
    }

    /** What MobileScanner's error builder shows in place of the picture. */
    private fun show(message: String) {
        if (!isOpen) return
        val label = text(message, 15f)
        label.gravity = Gravity.CENTER
        body.addView(label, 0, FrameLayout.LayoutParams(-1, -2, Gravity.CENTER).apply {
            leftMargin = dp(20f)
            rightMargin = dp(20f)
        })
    }

    /** Flutter's default text: line height 1.43 and letter spacing 0.25. */
    private fun text(value: String, size: Float) = TextView(activity).apply {
        text = value
        setTextColor(Color.WHITE)
        textSize = size
        letterSpacing = 0.25f / size
        if (Build.VERSION.SDK_INT >= 28) {
            lineHeight = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, size * 1.43f, resources.displayMetrics).toInt()
        }
    }

    /** `Icons.arrow_back`, the back button of Flutter's app bar on Android. */
    private class BackArrow(private val size: Int) : Drawable() {
        private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.WHITE }
        private val path = Path().apply {
            moveTo(20f, 11f)
            lineTo(7.83f, 11f)
            lineTo(13.42f, 5.41f)
            lineTo(12f, 4f)
            lineTo(4f, 12f)
            lineTo(12f, 20f)
            lineTo(13.41f, 18.59f)
            lineTo(7.83f, 13f)
            lineTo(20f, 13f)
            close()
        }

        override fun draw(canvas: Canvas) {
            canvas.save()
            canvas.translate(bounds.left.toFloat(), bounds.top.toFloat())
            canvas.scale(bounds.width() / 24f, bounds.height() / 24f)
            canvas.drawPath(path, paint)
            canvas.restore()
        }

        override fun getIntrinsicWidth() = size
        override fun getIntrinsicHeight() = size
        override fun setAlpha(alpha: Int) {
            paint.alpha = alpha
        }

        override fun setColorFilter(filter: ColorFilter?) {
            paint.colorFilter = filter
        }

        @Deprecated("Deprecated in Java")
        override fun getOpacity() = PixelFormat.TRANSLUCENT
    }
}
