package dev.airport.nsh

import android.content.Context
import android.util.Base64
import com.qusadprod.sing_box.core.Paths
import java.io.File

/** The user's rule sets in the core's working directory, as ios/App/CoreFiles.swift keeps them. */
internal class CoreFiles(private val context: Context) {
    fun ruleRoot(): File = File(Paths.workingDir(context), "rule-sets").also {
        if (!it.isDirectory && !it.mkdirs()) throw IllegalStateException("Cannot create the rule-set directory")
    }

    fun ruleNames(): List<String> = ruleRoot().list()?.toList() ?: emptyList()

    fun writeRule(name: String, base64: String) {
        val data = Base64.decode(base64, Base64.DEFAULT)
        val target = ruleFile(name)
        val staged = File(target.path + ".tmp")
        staged.writeBytes(data)
        move(staged, target)
    }

    /** `commitRuleSetFile`: the checked file takes its own name, and a file of the other format it
     * replaces goes. */
    fun commitRule(name: String): String {
        require(name.contains(".part.")) { "Not a staged rule-set file" }
        val committed = name.replace(".part.", ".")
        move(ruleFile(name), ruleFile(committed))
        val other = if (committed.endsWith(".srs")) committed.removeSuffix(".srs") + ".json"
        else committed.removeSuffix(".json") + ".srs"
        ruleFile(other).delete()
        return committed
    }

    fun discardRule(name: String) {
        val file = ruleFile(name)
        if (file.exists() && !file.delete()) throw IllegalStateException("Cannot delete the rule-set file")
    }

    private fun move(from: File, to: File) {
        if (to.exists()) to.delete()
        if (!from.renameTo(to)) throw IllegalStateException("Cannot move the rule-set file")
    }

    /** `safeRuleFileName`: the interface names files, never paths. */
    private fun ruleFile(name: String): File {
        require(Regex("^[a-f0-9]{16}(\\.part)?\\.(srs|json)$").matches(name)) { "Invalid rule-set file name" }
        return File(ruleRoot(), name)
    }
}
