package com.starbycove.openbox.keystore

import android.app.Activity
import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.security.KeyStore
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

private const val ANDROID_KEYSTORE_PROVIDER = "AndroidKeyStore"
private const val KEK_ALIAS = "com.starbycove.openbox.vault.kek"
private const val PREFS_NAME = "openbox_keystore_vault"
private const val PREF_WRAPPED_MASTER_KEY = "wrapped_master_key_v1"
private const val AES_GCM_TRANSFORMATION = "AES/GCM/NoPadding"
private const val GCM_IV_LENGTH_BYTES = 12
private const val GCM_TAG_LENGTH_BITS = 128
private const val MASTER_KEY_BYTES = 32

/**
 * Lightweight Android Keystore plugin for OpenBox companion.
 *
 * Uses a non-exportable AES-256-GCM wrapping key (KEK) stored inside
 * AndroidKeyStore to wrap/unwrap a 32-byte random master key persisted
 * in MODE_PRIVATE SharedPreferences. If an existing wrapped blob fails
 * to decrypt, an error is returned instead of silently regenerating a
 * new key so existing encrypted vault data is never orphaned.
 */
@TauriPlugin
class KeystorePlugin(private val activity: Activity) : Plugin(activity) {
    private val lock = Any()

    private fun getOrCreateKeystoreKek(): SecretKey {
        val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE_PROVIDER)
        keyStore.load(null)

        val existing = keyStore.getKey(KEK_ALIAS, null)
        if (existing is SecretKey) {
            return existing
        }

        val keyGen = KeyGenerator.getInstance(
            KeyProperties.KEY_ALGORITHM_AES,
            ANDROID_KEYSTORE_PROVIDER
        )
        val spec = KeyGenParameterSpec.Builder(
            KEK_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .setRandomizedEncryptionRequired(true)
            .build()
        keyGen.init(spec)
        return keyGen.generateKey()
    }

    private fun wrapMasterKey(kek: SecretKey, rawKey: ByteArray): String {
        val cipher = Cipher.getInstance(AES_GCM_TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, kek)
        val iv = cipher.iv
        require(iv != null && iv.size == GCM_IV_LENGTH_BYTES) {
            "Unexpected GCM IV size from AndroidKeyStore"
        }
        val ciphertext = cipher.doFinal(rawKey)
        val combined = ByteArray(iv.size + ciphertext.size)
        System.arraycopy(iv, 0, combined, 0, iv.size)
        System.arraycopy(ciphertext, 0, combined, iv.size, ciphertext.size)
        return Base64.encodeToString(combined, Base64.NO_WRAP or Base64.URL_SAFE or Base64.NO_PADDING)
    }

    private fun unwrapMasterKey(kek: SecretKey, encoded: String): ByteArray {
        val combined = Base64.decode(encoded, Base64.URL_SAFE or Base64.NO_PADDING)
        if (combined.size <= GCM_IV_LENGTH_BYTES + 16) {
            throw IllegalStateException("Wrapped master key payload is truncated or corrupted")
        }
        val iv = combined.copyOfRange(0, GCM_IV_LENGTH_BYTES)
        val ciphertext = combined.copyOfRange(GCM_IV_LENGTH_BYTES, combined.size)
        val cipher = Cipher.getInstance(AES_GCM_TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, kek, GCMParameterSpec(GCM_TAG_LENGTH_BITS, iv))
        val plain = cipher.doFinal(ciphertext)
        if (plain.size != MASTER_KEY_BYTES) {
            throw IllegalStateException("Unwrapped master key length mismatch (${plain.size})")
        }
        return plain
    }

    @Command
    fun hasMasterKey(invoke: Invoke) {
        try {
            val prefs = activity.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val exists = !prefs.getString(PREF_WRAPPED_MASTER_KEY, null).isNullOrBlank()
            val ret = JSObject()
            ret.put("exists", exists)
            invoke.resolve(ret)
        } catch (e: Exception) {
            invoke.reject("Failed to query Android Keystore master key: ${e.message}")
        }
    }

    @Command
    fun getOrCreateMasterKey(invoke: Invoke) {
        synchronized(lock) {
            try {
                val prefs = activity.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                val wrapped = prefs.getString(PREF_WRAPPED_MASTER_KEY, null)
                val kek = getOrCreateKeystoreKek()

                val (rawKey, created) = if (!wrapped.isNullOrBlank()) {
                    Pair(unwrapMasterKey(kek, wrapped), false)
                } else {
                    val generated = ByteArray(MASTER_KEY_BYTES)
                    SecureRandom().nextBytes(generated)
                    val newlyWrapped = wrapMasterKey(kek, generated)
                    val saved = prefs.edit().putString(PREF_WRAPPED_MASTER_KEY, newlyWrapped).commit()
                    if (!saved) {
                        throw IllegalStateException("Failed to persist wrapped master key")
                    }
                    Pair(generated, true)
                }

                val keyB64 = Base64.encodeToString(
                    rawKey,
                    Base64.NO_WRAP or Base64.URL_SAFE or Base64.NO_PADDING
                )
                val ret = JSObject()
                ret.put("keyB64", keyB64)
                ret.put("created", created)
                invoke.resolve(ret)
            } catch (e: Exception) {
                invoke.reject("Android Keystore master key operation failed: ${e.message}")
            }
        }
    }
}
