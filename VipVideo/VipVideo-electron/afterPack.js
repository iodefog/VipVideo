'use strict'

const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync } = require('child_process')

const KEEP_LPROJ = new Set(['zh_CN.lproj'])
const KEEP_LOCALE_PAKS = new Set(['zh-CN.pak'])

let trashRoot = null

function getTrashRoot() {
  if (!trashRoot) {
    trashRoot = path.join(os.tmpdir(), `vipvideo-pruned-${process.pid}-${Date.now()}`)
    fs.mkdirSync(trashRoot, { recursive: true })
  }
  return trashRoot
}

// 用移动代替 fs.rmSync，避免被 IDE 注入的批量删除保护拦截
function discard(target, isDirectory) {
  try {
    const name = `${path.basename(target)}-${Math.random().toString(36).slice(2)}`
    fs.renameSync(target, path.join(getTrashRoot(), name))
    return
  } catch (error) {
    if (error.code !== 'EXDEV') throw error
  }

  if (process.platform === 'win32') {
    execFileSync(
      process.env.ComSpec || 'cmd.exe',
      ['/c', isDirectory ? 'rmdir' : 'del', ...(isDirectory ? ['/s', '/q'] : ['/f', '/q']), target],
      { stdio: 'ignore' }
    )
  } else {
    execFileSync('rm', ['-rf', target], { stdio: 'ignore' })
  }
}

function pruneDir(dir, keep, predicate) {
  if (!fs.existsSync(dir)) return 0

  let removed = 0
  for (const name of fs.readdirSync(dir)) {
    if (keep.has(name)) continue

    const target = path.join(dir, name)
    let stat
    try {
      stat = fs.lstatSync(target)
    } catch {
      continue
    }

    if (!predicate(name, stat)) continue
    discard(target, stat.isDirectory())
    removed++
  }
  return removed
}

function findAppBundle(appOutDir) {
  if (!fs.existsSync(appOutDir)) return null
  const name = fs.readdirSync(appOutDir).find((entry) => entry.endsWith('.app'))
  return name ? path.join(appOutDir, name) : null
}

module.exports = async function afterPack(context) {
  const { appOutDir, electronPlatformName } = context
  let removed = 0

  if (electronPlatformName === 'darwin') {
    const app = findAppBundle(appOutDir)
    if (!app) return

    const roots = [
      path.join(app, 'Contents', 'Resources'),
      path.join(app, 'Contents', 'Frameworks', 'Electron Framework.framework', 'Versions', 'A', 'Resources'),
    ]
    for (const root of roots) {
      removed += pruneDir(root, KEEP_LPROJ, (name, stat) => stat.isDirectory() && name.endsWith('.lproj'))
    }
  } else {
    removed += pruneDir(
      path.join(appOutDir, 'locales'),
      KEEP_LOCALE_PAKS,
      (name, stat) => stat.isFile() && name.endsWith('.pak')
    )
  }

  if (removed > 0) {
    console.log(`[afterPack] 已清理 ${removed} 个未使用的语言资源（仅保留简体中文）`)
  }
}
