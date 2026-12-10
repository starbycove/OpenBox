package com.starbycove.openbox.android

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Color
import android.hardware.camera2.CameraCaptureSession
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraDevice
import android.hardware.camera2.CameraManager
import android.hardware.camera2.CaptureRequest
import android.media.Image
import android.media.ImageReader
import android.os.Handler
import android.os.HandlerThread
import android.util.Size
import android.view.Gravity
import android.view.Surface
import android.view.TextureView
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import com.google.zxing.BarcodeFormat
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.MultiFormatReader
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.ReaderException
import com.google.zxing.common.HybridBinarizer
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.abs

/**
 * Camera preview drawn on top of the already-visible companion activity.
 *
 * Starting a second activity on HyperOS (especially while FLAG_SECURE was set
 * on the task) moves the whole task to the background, which looks like the
 * app was minimized. This overlay never leaves the current activity.
 */
class QrScanOverlay(
    private val activity: Activity,
    private val onFinished: (status: String, content: String?, message: String?) -> Unit,
) {
    private val preview: TextureView
    private val messageView: TextView
    private val actionButton: Button
    val view: FrameLayout

    private val delivered = AtomicBoolean(false)
    private val decoding = AtomicBoolean(false)
    private val openingCamera = AtomicBoolean(false)
    private var cameraWanted = false
    private var permissionDenied = false
    private var blocked = false

    private var cameraDevice: CameraDevice? = null
    private var captureSession: CameraCaptureSession? = null
    private var imageReader: ImageReader? = null
    private var cameraThread: HandlerThread? = null
    private var cameraHandler: Handler? = null
    private var backCallback: OnBackPressedCallback? = null
    @Volatile private var hostPaused = false
    @Volatile private var cameraGeneration = 0
    private val mainHandler = Handler(android.os.Looper.getMainLooper())

    private val reader = MultiFormatReader().apply {
        setHints(
            mapOf(
                DecodeHintType.POSSIBLE_FORMATS to listOf(BarcodeFormat.QR_CODE),
                DecodeHintType.CHARACTER_SET to "UTF-8",
            )
        )
    }

    init {
        val root = FrameLayout(activity).apply {
            setBackgroundColor(Color.BLACK)
            isClickable = true
            elevation = 1000f
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
        }
        preview = TextureView(activity).apply {
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT,
            )
            surfaceTextureListener = object : TextureView.SurfaceTextureListener {
                override fun onSurfaceTextureAvailable(
                    surface: android.graphics.SurfaceTexture,
                    width: Int,
                    height: Int,
                ) {
                    if (cameraWanted && hasCameraPermission()) openCameraIfReady()
                }

                override fun onSurfaceTextureSizeChanged(
                    surface: android.graphics.SurfaceTexture,
                    width: Int,
                    height: Int,
                ) = Unit

                override fun onSurfaceTextureDestroyed(surface: android.graphics.SurfaceTexture): Boolean {
                    closeCamera()
                    return true
                }

                override fun onSurfaceTextureUpdated(surface: android.graphics.SurfaceTexture) = Unit
            }
        }
        val panel = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(0xCC000000.toInt())
            setPadding(dp(20), dp(16), dp(20), dp(28))
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.BOTTOM,
            )
        }
        messageView = TextView(activity).apply {
            setTextColor(Color.WHITE)
            textSize = 15f
            text = "正在打开相机…"
        }
        actionButton = Button(activity).apply {
            text = "取消"
            setOnClickListener { finishFromUi() }
        }
        panel.addView(messageView)
        panel.addView(
            actionButton,
            LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT,
            ).apply { topMargin = dp(12) },
        )
        root.addView(preview)
        root.addView(panel)
        view = root
    }

    fun attach() {
        ensureCameraThread()
        activity.addContentView(
            view,
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            ),
        )
        view.bringToFront()
        val host = activity as? AppCompatActivity ?: return
        val callback = object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                finishFromUi()
            }
        }
        host.onBackPressedDispatcher.addCallback(host, callback)
        backCallback = callback
    }

    fun detach() {
        delivered.set(true)
        cameraWanted = false
        backCallback?.remove()
        backCallback = null
        closeCamera()
        cameraThread?.quitSafely()
        cameraThread = null
        cameraHandler = null
        (view.parent as? ViewGroup)?.removeView(view)
    }

    fun onHostPause() {
        hostPaused = true
        closeCamera()
    }

    fun onHostResume() {
        hostPaused = false
        if (cameraWanted && hasCameraPermission() && !delivered.get()) {
            openCameraIfReady()
        }
    }

    fun hasCameraPermission(): Boolean {
        return ContextCompat.checkSelfPermission(activity, Manifest.permission.CAMERA) ==
            PackageManager.PERMISSION_GRANTED
    }

    fun hasCameraHardware(): Boolean {
        val pm = activity.packageManager
        return pm.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY) ||
            pm.hasSystemFeature(PackageManager.FEATURE_CAMERA)
    }

    fun beginScanning() {
        if (delivered.get()) return
        permissionDenied = false
        blocked = false
        cameraWanted = true
        preview.visibility = View.VISIBLE
        messageView.text = "将二维码放入画面"
        actionButton.text = "取消"
        if (!hostPaused) openCameraIfReady()
    }

    fun showBlocked(text: String, denied: Boolean) {
        if (delivered.get()) return
        cameraWanted = false
        permissionDenied = denied
        blocked = true
        closeCamera()
        preview.visibility = View.GONE
        messageView.text = text
        actionButton.text = "返回"
    }

    private fun finishFromUi() {
        when {
            permissionDenied -> finish(
                STATUS_DENIED,
                null,
                "未授予相机权限。请在系统设置中允许 OpenBox 使用相机，或手动粘贴配对串。",
            )
            blocked -> finish(STATUS_UNAVAILABLE, null, messageView.text?.toString())
            else -> finish(STATUS_CANCELLED, null, null)
        }
    }

    private fun finish(status: String, content: String?, message: String?) {
        if (!delivered.compareAndSet(false, true)) return
        cameraWanted = false
        closeCamera()
        onFinished(status, content, message)
    }

    private fun ensureCameraThread() {
        if (cameraThread != null) return
        val thread = HandlerThread("openbox-qr-camera")
        thread.start()
        cameraThread = thread
        cameraHandler = Handler(thread.looper)
    }

    private fun openCameraIfReady() {
        if (delivered.get() || !preview.isAvailable || !hasCameraPermission()) return
        val handler = cameraHandler ?: return
        handler.post {
            try {
                openCameraOnBackground()
            } catch (t: Throwable) {
                openingCamera.set(false)
                mainHandler.post {
                    showBlocked(
                        "相机打开失败（${t.message ?: "未知错误"}）。请返回后手动粘贴配对串。",
                        denied = false,
                    )
                }
            }
        }
    }

    @SuppressLint("MissingPermission")
    private fun openCameraOnBackground() {
        if (delivered.get() || hostPaused || cameraDevice != null || !openingCamera.compareAndSet(false, true)) return
        val generation = cameraGeneration
        val manager = activity.getSystemService(Context.CAMERA_SERVICE) as? CameraManager
            ?: throw IllegalStateException("系统没有相机服务")
        val cameraId = chooseCameraId(manager)
            ?: throw IllegalStateException("没有可用的后置或前置相机")
        val characteristics = manager.getCameraCharacteristics(cameraId)
        val map = characteristics.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP)
            ?: throw IllegalStateException("相机不提供预览尺寸")
        val size = chooseSize(map.getOutputSizes(android.graphics.ImageFormat.YUV_420_888))
        mainHandler.post {
            if (delivered.get() || hostPaused || generation != cameraGeneration || !preview.isAvailable) {
                openingCamera.set(false)
                return@post
            }
            try {
                val texture = preview.surfaceTexture ?: run {
                    openingCamera.set(false)
                    return@post
                }
                texture.setDefaultBufferSize(size.width, size.height)
                val previewSurface = Surface(texture)
                val reader = ImageReader.newInstance(
                    size.width,
                    size.height,
                    android.graphics.ImageFormat.YUV_420_888,
                    2,
                )
                imageReader = reader
                reader.setOnImageAvailableListener({ imageReader ->
                    val image = try {
                        imageReader.acquireLatestImage()
                    } catch (_: Throwable) {
                        null
                    } ?: return@setOnImageAvailableListener
                    try {
                        decode(image)
                    } catch (_: Throwable) {
                        // A bad frame must not take down the process.
                    } finally {
                        try {
                            image.close()
                        } catch (_: Throwable) {
                        }
                    }
                }, cameraHandler)
                manager.openCamera(cameraId, object : CameraDevice.StateCallback() {
                    override fun onOpened(camera: CameraDevice) {
                        if (delivered.get() || hostPaused || generation != cameraGeneration) {
                            camera.close()
                            openingCamera.set(false)
                            return
                        }
                        cameraDevice = camera
                        try {
                            camera.createCaptureSession(
                                listOf(previewSurface, reader.surface),
                                object : CameraCaptureSession.StateCallback() {
                                    override fun onConfigured(session: CameraCaptureSession) {
                                        if (delivered.get()) {
                                            session.close()
                                            return
                                        }
                                        captureSession = session
                                        try {
                                            val request = camera.createCaptureRequest(
                                                CameraDevice.TEMPLATE_PREVIEW,
                                            )
                                            request.addTarget(previewSurface)
                                            request.addTarget(reader.surface)
                                            request.set(
                                                CaptureRequest.CONTROL_AF_MODE,
                                                CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE,
                                            )
                                            session.setRepeatingRequest(
                                                request.build(),
                                                null,
                                                cameraHandler,
                                            )
                                        } catch (t: Throwable) {
                                            mainHandler.post {
                                                showBlocked(
                                                    "相机预览启动失败（${t.message ?: "未知错误"}）。请返回后手动粘贴配对串。",
                                                    denied = false,
                                                )
                                            }
                                        }
                                    }

                                    override fun onConfigureFailed(session: CameraCaptureSession) {
                                        mainHandler.post {
                                            showBlocked(
                                                "相机配置失败。请返回后手动粘贴配对串。",
                                                denied = false,
                                            )
                                        }
                                    }
                                },
                                cameraHandler,
                            )
                        } catch (t: Throwable) {
                            mainHandler.post {
                                showBlocked(
                                    "相机会话创建失败（${t.message ?: "未知错误"}）。请返回后手动粘贴配对串。",
                                    denied = false,
                                )
                            }
                        }
                    }

                    override fun onDisconnected(camera: CameraDevice) {
                        camera.close()
                        if (cameraDevice == camera) cameraDevice = null
                        openingCamera.set(false)
                    }

                    override fun onError(camera: CameraDevice, error: Int) {
                        camera.close()
                        if (cameraDevice == camera) cameraDevice = null
                        openingCamera.set(false)
                        if (delivered.get() || generation != cameraGeneration) return
                        mainHandler.post {
                            if (generation != cameraGeneration) return@post
                            showBlocked(
                                "相机出错（代码 $error）。请返回后手动粘贴配对串。",
                                denied = false,
                            )
                        }
                    }
                }, mainHandler)
            } catch (t: SecurityException) {
                openingCamera.set(false)
                showBlocked(
                    "系统拒绝了相机访问。请在系统设置中允许 OpenBox 使用相机，或返回后手动粘贴配对串。",
                    denied = true,
                )
            } catch (t: Throwable) {
                openingCamera.set(false)
                showBlocked(
                    "相机打开失败（${t.message ?: "未知错误"}）。请返回后手动粘贴配对串。",
                    denied = false,
                )
            }
        }
    }

    private fun chooseCameraId(manager: CameraManager): String? {
        val ids = try {
            manager.cameraIdList
        } catch (_: Throwable) {
            return null
        }
        var fallback: String? = null
        for (id in ids) {
            val facing = try {
                manager.getCameraCharacteristics(id).get(CameraCharacteristics.LENS_FACING)
            } catch (_: Throwable) {
                null
            }
            if (facing == CameraCharacteristics.LENS_FACING_BACK) return id
            if (fallback == null) fallback = id
        }
        return fallback
    }

    private fun chooseSize(choices: Array<Size>?): Size {
        if (choices.isNullOrEmpty()) return Size(1280, 720)
        val target = 1280 * 720
        return choices.minByOrNull { abs(it.width * it.height - target) } ?: choices[0]
    }

    private fun decode(image: Image) {
        if (delivered.get()) return
        if (!decoding.compareAndSet(false, true)) return
        try {
            val width = image.width
            val height = image.height
            val luma = yPlane(image) ?: return
            val source = PlanarYUVLuminanceSource(
                luma,
                width,
                height,
                0,
                0,
                width,
                height,
                false,
            )
            val bitmap = BinaryBitmap(HybridBinarizer(source))
            val text = try {
                reader.decodeWithState(bitmap).text
            } catch (_: ReaderException) {
                null
            } finally {
                reader.reset()
            }
            val content = text?.trim().orEmpty()
            if (content.isNotEmpty()) {
                mainHandler.post { finish(STATUS_OK, content, null) }
            }
        } finally {
            decoding.set(false)
        }
    }

    private fun yPlane(image: Image): ByteArray? {
        val plane = image.planes.firstOrNull() ?: return null
        val width = image.width
        val height = image.height
        val buffer = plane.buffer
        val rowStride = plane.rowStride
        val pixelStride = plane.pixelStride
        if (width <= 0 || height <= 0 || rowStride <= 0 || pixelStride <= 0) return null
        val out = ByteArray(width * height)
        buffer.rewind()
        var offset = 0
        for (row in 0 until height) {
            val rowStart = row * rowStride
            if (pixelStride == 1) {
                if (rowStart + width > buffer.limit()) return null
                buffer.position(rowStart)
                buffer.get(out, offset, width)
            } else {
                for (col in 0 until width) {
                    val index = rowStart + col * pixelStride
                    if (index >= buffer.limit()) return null
                    out[offset + col] = buffer.get(index)
                }
            }
            offset += width
        }
        return out
    }

    private fun closeCamera() {
        cameraGeneration += 1
        try {
            captureSession?.close()
        } catch (_: Throwable) {
        }
        captureSession = null
        try {
            cameraDevice?.close()
        } catch (_: Throwable) {
        }
        cameraDevice = null
        try {
            imageReader?.close()
        } catch (_: Throwable) {
        }
        imageReader = null
        openingCamera.set(false)
    }

    private fun dp(value: Int): Int {
        return (value * activity.resources.displayMetrics.density).toInt()
    }

    companion object {
        const val STATUS_OK = "ok"
        const val STATUS_DENIED = "denied"
        const val STATUS_CANCELLED = "cancelled"
        const val STATUS_UNAVAILABLE = "unavailable"
    }
}
