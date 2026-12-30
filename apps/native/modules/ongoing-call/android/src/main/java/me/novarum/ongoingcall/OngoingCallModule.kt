package me.novarum.ongoingcall

import android.content.Intent
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class OngoingCallModule : Module() {
  private val context
    get() = requireNotNull(appContext.reactContext)

  override fun definition() = ModuleDefinition {
    Name("OngoingCall")

    // startService instead of startForegroundService: calls start with the app open, and the latter crashes the
    // app when a call ends before the service is up. From the background it throws, and the call goes on without.
    Function("start") { title: String, text: String ->
      runCatching {
        context.startService(
          Intent(context, CallService::class.java).putExtra("title", title).putExtra("text", text)
        )
      }
      Unit
    }

    Function("stop") { stop() }

    // a JS reload drops the call without leaving it
    OnDestroy { stop() }
  }

  private fun stop() {
    val context = appContext.reactContext ?: return
    context.stopService(Intent(context, CallService::class.java))
  }
}
