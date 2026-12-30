# fontTools открывает woff2 через модуль brotli. Отдельно его не ставим: распаковку делает Node, он всё равно есть.
import subprocess

error = RuntimeError


def decompress(data):
    code = "const c=[];process.stdin.on('data',d=>c.push(d)).on('end',()=>process.stdout.write(require('zlib').brotliDecompressSync(Buffer.concat(c))))"
    return subprocess.run(["node", "-e", code], input=bytes(data), stdout=subprocess.PIPE, check=True).stdout
