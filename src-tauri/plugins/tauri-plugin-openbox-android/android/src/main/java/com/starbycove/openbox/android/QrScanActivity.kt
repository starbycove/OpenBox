package com.starbycove.openbox.android

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.hardware.camera2.CameraCaptureSession
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraDevice
import android.hardware.camera2.CameraManager
import android.hardware.camera2.CaptureRequest
import android.media.Image
import android.media.ImageReader
import android.os.Bundle
import android.os.Handler
import android.os.HandlerThread
import android.util.Size
import android.view.Gravity
import android.view.Surface
import android.view.TextureView
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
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
 * Camera2 + ZXing QR screen.
 *
 * The Tauri barcode plugin opens Play Services ML Kit with BarcodeScanning.getClient()
 * on the main thread and does not catch that failure. On HyperOS without a usable
 * Play Services barcode module (Redmi K90, Android 16) that throw kills the process.
 * This activity reports denial and camera errors back to the caller instead.
 */
class QrScanActivity : Activity() {
    private lateinit var preview: TextureView
    private lateinit var messageView: TextView
    private lateinit var actionButton: Button

    private val delivered = AtomicBoolean(false)
    private val decoding = AtomicBoolean(false)
    private val openingCamera = AtomicBoolean(false)
    private var cameraWanted = false
    private var permissionDenied = false

    private var cameraDevice: CameraDevice? = null
    private var captureSession: CameraCaptureSession? = null
    private var imageReader: ImageReader? = null
    private var cameraThread: HandlerThread? = null
    private var cameraHandler: Handler? = null
    private val mainHandler = Handler(android.os.Looper.getMainLooper())

    private val reader = MultiFormatReader().apply {
        setHints(
            mapOf(
                DecodeHintType.POSSIBLE_FORMATS to listOf(BarcodeFormat.QR_CODE),
                DecodeHintType.CHARACTER_SET to "UTF-8",
            )
        )
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        try {
            window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
            setContentView(buildUi())
            ensureCameraThread()
            when {
                !hasCameraHardware() -> showBlocked(
                    "这台手机没有可用的相机。请返回后，手动粘贴 Mac 上的配对串或同步串。",
                    denied = false,
                )
                hasCameraPermission() -> beginScanning()
                // Ask once per screen. A recreated activity must not request again,
                // or denying permission on HyperOS can reopen the dialog forever.
                savedInstanceState != null -> showBlocked(
                    "未授予相机权限，扫码无法继续。\n\n请在系统设置中允许 OpenBox 使用相机，或返回后手动粘贴 Mac 上的配对串。",
                    denied = true,
                )
                else -> requestCameraAccess()
            }
        } catch (t: Throwable) {
            finishWith(STATUS_UNAVAILABLE, null, t.message ?: "无法打开扫码界面")
        }
    }

    override fun onResume() {
        super.onResume()
        if (cameraWanted && hasCameraPermission() && !delivered.get()) {
            openCameraIfReady()
        }
    }

    override fun onPause() {
        closeCamera()
        super.onPause()
    }

    override fun onDestroy() {
        closeCamera()
        cameraThread?.quitSafely()
        cameraThread = null
        cameraHandler = null
        if (!delivered.get()) {
            setResult(RESULT_CANCELED)
        }
        super.onDestroy()
    }

    @Deprecated("Back closes the scanner without killing the app.")
    override fun onBackPressed() {
        if (permissionDenied) {
            finishWith(
                STATUS_DENIED,
                null,
                "未授予相机权限。请在系统设置中允许 OpenBox 使用相机，或手动粘贴配对串。",
            )
        } else {
            finishWith(STATUS_CANCELLED, null, null)
        }
    }

    private fun buildUi(): View {
        val root = FrameLayout(this).apply {
            setBackgroundColor(Color.BLACK)
        }
        preview = TextureView(this).apply {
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
        val panel = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(0xCC000000.toInt())
            setPadding(dp(20), dp(16), dp(20), dp(28))
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.BOTTOM,
            )
        }
        messageView = TextView(this).apply {
            setTextColor(Color.WHITE)
            textSize = 15f
            text = "将二维码放入画面"
        }
        actionButton = Button(this).apply {
            text = "取消"
            setOnClickListener {
                if (permissionDenied) {
                    finishWith(
                        STATUS_DENIED,
                        null,
                        "未授予相机权限。请在系统设置中允许 OpenBox 使用相机，或手动粘贴配对串。",
                    )
                } else if (!cameraWanted) {
                    finishWith(STATUS_UNAVAILABLE, null, messageView.text?.toString())
                } else {
                    finishWith(STATUS_CANCELLED, null, null)
                }
            }
        }
        panel.addView(messageView)
        panel.addView(actionButton, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT,
        ).apply { topMargin = dp(12) })
        root.addView(preview)
        root.addView(panel)
        return root
    }

    private fun requestCameraAccess() {
        try {
            requestPermissions(arrayOf(Manifest.permission.CAMERA), REQUEST_CAMERA)
        } catch (t: Throwable) {
            showBlocked(
                "系统没有弹出相机权限（${t.message ?: "权限申请失败"}）。请在系统设置中允许 OpenBox 使用相机，或返回后手动粘贴配对串。",
                denied = true,
            )
        }
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray,
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode != REQUEST_CAMERA) return
        if (grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED) {
            beginScanning()
        } else {
            showBlocked(
                "未授予相机权限，扫码无法继续。\n\n请在系统设置中允许 OpenBox 使用相机，或返回后手动粘贴 Mac 上的配对串。",
                denied = true,
            )
        }
    }

    private fun beginScanning() {
        permissionDenied = false
        cameraWanted = true
        preview.visibility = View.VISIBLE
        messageView.text = "将二维码放入画面"
        actionButton.text = "取消"
        openCameraIfReady()
    }

    private fun showBlocked(text: String, denied: Boolean) {
        cameraWanted = false
        permissionDenied = denied
        closeCamera()
        preview.visibility = View.GONE
        messageView.text = text
        actionButton.text = "返回"
    }

    private fun hasCameraPermission(): Boolean {
        return ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) ==
            PackageManager.PERMISSION_GRANTED
    }

    private fun hasCameraHardware(): Boolean {
        val pm = packageManager
        return pm.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY) ||
            pm.hasSystemFeature(PackageManager.FEATURE_CAMERA)
    }

    private fun ensureCameraThread() {
        if (cameraThread != null) return
        val thread = HandlerThread("openbox-qr-camera")
        thread.start()
        cameraThread = thread
        cameraHandler = Handler(thread.looper)
    }

    private fun openCameraIfReady() {
        if (!preview.isAvailable || !hasCameraPermission() || delivered.get()) return
        val handler = cameraHandler ?: return
        handler.post {
            try {
                openCameraOnBackground()
            } catch (t: Throwable) {
                openingCamera.set(false)
                mainHandler.post {
                    if (!delivered.get()) {
                        showBlocked(
                            "相机打开失败（${t.message ?: "未知错误"}）。请返回后手动粘贴配对串。",
                            denied = false,
                        )
                    }
                }
            }
        }
    }

    @SuppressLint("MissingPermission")
    private fun openCameraOnBackground() {
        if (delivered.get() || cameraDevice != null || !openingCamera.compareAndSet(false, true)) return
        val manager = getSystemService(Context.CAMERA_SERVICE) as? CameraManager
            ?: throw IllegalStateException("系统没有相机服务")
        val cameraId = chooseCameraId(manager)
            ?: throw IllegalStateException("没有可用的后置或前置相机")
        val characteristics = manager.getCameraCharacteristics(cameraId)
        val map = characteristics.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP)
            ?: throw IllegalStateException("相机不提供预览尺寸")
        val size = chooseSize(map.getOutputSizes(android.graphics.ImageFormat.YUV_420_888))
        mainHandler.post {
            if (delivered.get() || !preview.isAvailable) {
                openingCamera.set(false)
                return@post
            }
            try {
                val texture = preview.surfaceTexture ?: return@post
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
                        cameraDevice = camera
                        try {
                            camera.createCaptureSession(
                                listOf(previewSurface, reader.surface),
                                object : CameraCaptureSession.StateCallback() {
                                    override fun onConfigured(session: CameraCaptureSession) {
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
                        mainHandler.post {
                            if (!delivered.get()) {
                                showBlocked(
                                    "相机出错（代码 $error）。请返回后手动粘贴配对串。",
                                    denied = false,
                                )
                            }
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
                mainHandler.post { finishWith(STATUS_OK, content, null) }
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

    private fun finishWith(status: String, content: String?, message: String?) {
        if (!delivered.compareAndSet(false, true)) return
        closeCamera()
        val data = Intent()
        data.putExtra(EXTRA_STATUS, status)
        if (!content.isNullOrEmpty()) data.putExtra(EXTRA_CONTENT, content)
        if (!message.isNullOrEmpty()) data.putExtra(EXTRA_MESSAGE, message)
        setResult(RESULT_OK, data)
        finish()
    }

    private fun dp(value: Int): Int {
        return (value * resources.displayMetrics.density).toInt()
    }

    companion object {
        const val EXTRA_STATUS = "status"
        const val EXTRA_CONTENT = "content"
        const val EXTRA_MESSAGE = "message"
        const val STATUS_OK = "ok"
        const val STATUS_DENIED = "denied"
        const val STATUS_CANCELLED = "cancelled"
        const val STATUS_UNAVAILABLE = "unavailable"
        private const val REQUEST_CAMERA = 4108
    }
}
