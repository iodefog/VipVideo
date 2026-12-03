'use strict'

const fs = require('fs')
const os = require('os')
const path = require('path')

const CHROME_VERSION = String((process.versions && process.versions.chrome) || '152.0.0.0')
const CHROME_MAJOR = CHROME_VERSION.split('.')[0]
const UA = `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME_VERSION} Safari/537.36`

const IQIYI_URLS = ['*://*.iqiyi.com/*', '*://iqiyi.com/*']

function applyBrowserIdentity(s) {
  s.setUserAgent(UA)

  if (s.__vipVideoIdentityApplied) return
  s.__vipVideoIdentityApplied = true

  s.webRequest.onBeforeSendHeaders({ urls: IQIYI_URLS }, (details, callback) => {
    const headers = details.requestHeaders || {}
    headers['sec-ch-ua'] = `"Google Chrome";v="${CHROME_MAJOR}", "Chromium";v="${CHROME_MAJOR}", "Not_A Brand";v="24"`
    headers['sec-ch-ua-mobile'] = '?0'
    headers['sec-ch-ua-platform'] = '"macOS"'
    headers['sec-ch-ua-full-version-list'] = `"Google Chrome";v="${CHROME_VERSION}", "Chromium";v="${CHROME_VERSION}", "Not_A Brand";v="24.0.0.0"`
    callback({ requestHeaders: headers })
  })
}

function cdmRoots() {
  const home = os.homedir()
  const local = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local')
  const programFiles = process.env.PROGRAMFILES || 'C:\\Program Files'

  if (process.platform === 'darwin') {
    return [
      path.join(home, 'Library', 'Application Support', 'Google', 'Chrome', 'WidevineCDM'),
      path.join(home, 'Library', 'Application Support', 'Google', 'Chrome Beta', 'WidevineCDM'),
      path.join(home, 'Library', 'Application Support', 'Microsoft Edge', 'WidevineCDM'),
      path.join('/Library', 'Application Support', 'Google', 'Chrome', 'WidevineCDM'),
    ]
  }
  if (process.platform === 'win32') {
    return [
      path.join(local, 'Google', 'Chrome', 'User Data', 'WidevineCDM'),
      path.join(local, 'Microsoft', 'Edge', 'User Data', 'WidevineCDM'),
      path.join(programFiles, 'Google', 'Chrome', 'Application'),
      path.join(programFiles, 'Microsoft', 'Edge', 'Application'),
    ]
  }
  return [
    path.join(home, '.config', 'google-chrome', 'WidevineCDM'),
    path.join(home, '.config', 'chromium', 'WidevineCDM'),
    '/opt/google/chrome',
  ]
}

function findFile(startDir, names, maxDepth = 5) {
  if (!startDir || !fs.existsSync(startDir)) return null
  let entries
  try {
    entries = fs.readdirSync(startDir, { withFileTypes: true })
  } catch (_) {
    return null
  }

  for (const entry of entries) {
    if (names.includes(entry.name)) {
      const full = path.join(startDir, entry.name)
      if (fs.statSync(full).isFile()) return full
    }
  }
  if (maxDepth <= 0) return null

  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const found = findFile(path.join(startDir, entry.name), names, maxDepth - 1)
    if (found) return found
  }
  return null
}

function readCdmVersion(filePath) {
  let dir = path.dirname(filePath)
  for (let i = 0; i < 6 && dir && dir !== path.parse(dir).root; i++) {
    const manifest = path.join(dir, 'manifest.json')
    if (fs.existsSync(manifest)) {
      try {
        const version = JSON.parse(fs.readFileSync(manifest, 'utf-8')).version
        if (version && /^\d+(\.\d+)+$/.test(version)) return version
      } catch (_) { /* ignore */ }
    }
    const name = path.basename(dir)
    if (/^\d+(\.\d+)+$/.test(name)) return name
    dir = path.dirname(dir)
  }
  return null
}

// 在 app.ready 之前调用：探测本机 Chrome/Edge 已安装的 Widevine CDM 并启用
function enableWidevineIfAvailable(app) {
  const adapterNames = process.platform === 'darwin'
    ? ['widevinecdmadapter.plugin', 'libwidevinecdm.dylib']
    : process.platform === 'win32'
      ? ['widevinecdmadapter.dll', 'widevinecdm.dll']
      : ['libwidevinecdmadapter.so', 'libwidevinecdm.so']

  for (const root of cdmRoots()) {
    const file = findFile(root, adapterNames)
    if (!file) continue
    const version = readCdmVersion(file)
    if (!version) continue

    app.commandLine.appendSwitch('widevine-cdm-path', file)
    app.commandLine.appendSwitch('widevine-cdm-version', version)
    return { path: file, version }
  }
  return null
}

module.exports = { applyBrowserIdentity, enableWidevineIfAvailable, UA, CHROME_VERSION, CHROME_MAJOR }
