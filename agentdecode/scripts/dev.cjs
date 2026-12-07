// Starts `next dev` from this package's directory regardless of the caller's cwd.
const { spawn } = require('node:child_process')
const path = require('node:path')
const root = path.join(__dirname, '..')
const child = spawn(process.execPath, [path.join(root, 'node_modules', 'next', 'dist', 'bin', 'next'), 'dev', '-p', process.env.PORT || '3000'], { cwd: root, stdio: 'inherit' })
child.on('exit', (code) => process.exit(code ?? 0))
