/** Een kleine SFTP-server voor de tests, die een map op schijf gebruikt. */
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import ssh2 from "ssh2";

const { Server, utils } = ssh2;
const { STATUS_CODE, OPEN_MODE } = utils.sftp;

export function fakeSftp(root: string, user: string, password: string) {
  const hostKey = utils.generateKeyPairSync("ed25519").private;
  const server = new Server({ hostKeys: [hostKey] }, (client) => {
    client.on("authentication", (ctx) => {
      if (ctx.username === user && ctx.method === "password" && ctx.password === password) ctx.accept();
      else ctx.reject(["password"]);
    });
    client.on("error", () => {});
    client.on("ready", () => {
      client.on("session", (accept) => {
        const session = accept();
        session.on("sftp", (acceptSftp) => {
          const sftp = acceptSftp();
          type H = { fd?: number; dir?: string[]; path?: string };
          const handles = new Map<number, H>();
          let next = 0;
          const real = (p: string) => path.join(root, path.posix.normalize(`/${p}`));
          const handle = (h: Buffer) => handles.get(h.readUInt32BE(0));
          const newHandle = (v: H) => {
            const b = Buffer.alloc(4);
            b.writeUInt32BE(++next);
            handles.set(next, v);
            return b;
          };
          const attrs = (st: fs.Stats) => ({ mode: st.mode, uid: 0, gid: 0, size: st.size, atime: st.atimeMs / 1000, mtime: st.mtimeMs / 1000 });
          sftp.on("OPEN", (id, file, flags) => {
            try {
              const mode = flags & OPEN_MODE.WRITE ? (flags & OPEN_MODE.APPEND ? "a" : "w") : "r";
              sftp.handle(id, newHandle({ fd: fs.openSync(real(file), mode) }));
            } catch {
              sftp.status(id, STATUS_CODE.NO_SUCH_FILE);
            }
          });
          sftp.on("WRITE", (id, h, offset, data) => {
            fs.writeSync(handle(h)!.fd!, data, 0, data.length, offset);
            sftp.status(id, STATUS_CODE.OK);
          });
          sftp.on("READ", (id, h, offset, len) => {
            const buf = Buffer.alloc(len);
            const n = fs.readSync(handle(h)!.fd!, buf, 0, len, offset);
            if (n === 0) sftp.status(id, STATUS_CODE.EOF);
            else sftp.data(id, buf.subarray(0, n));
          });
          sftp.on("FSTAT", (id, h) => sftp.attrs(id, attrs(fs.fstatSync(handle(h)!.fd!))));
          for (const ev of ["STAT", "LSTAT"] as const)
            sftp.on(ev, (id: number, p: string) => {
              try {
                sftp.attrs(id, attrs(fs.statSync(real(p))));
              } catch {
                sftp.status(id, STATUS_CODE.NO_SUCH_FILE);
              }
            });
          sftp.on("CLOSE", (id, h) => {
            const x = handle(h);
            if (x?.fd !== undefined) fs.closeSync(x.fd);
            handles.delete(h.readUInt32BE(0));
            sftp.status(id, STATUS_CODE.OK);
          });
          sftp.on("OPENDIR", (id, p) => {
            try {
              sftp.handle(id, newHandle({ dir: fs.readdirSync(real(p)), path: real(p) }));
            } catch {
              sftp.status(id, STATUS_CODE.NO_SUCH_FILE);
            }
          });
          sftp.on("READDIR", (id, h) => {
            const x = handle(h)!;
            if (!x.dir) return sftp.status(id, STATUS_CODE.FAILURE);
            if (!x.dir.length) return sftp.status(id, STATUS_CODE.EOF);
            const names = x.dir.splice(0);
            sftp.name(id, names.map((n) => ({ filename: n, longname: n, attrs: attrs(fs.statSync(path.join(x.path!, n))) })));
          });
          sftp.on("MKDIR", (id, p) => {
            try {
              fs.mkdirSync(real(p));
              sftp.status(id, STATUS_CODE.OK);
            } catch {
              sftp.status(id, STATUS_CODE.FAILURE);
            }
          });
          sftp.on("REMOVE", (id, p) => {
            try {
              fs.unlinkSync(real(p));
              sftp.status(id, STATUS_CODE.OK);
            } catch {
              sftp.status(id, STATUS_CODE.NO_SUCH_FILE);
            }
          });
          sftp.on("RENAME", (id, from, to) => {
            if (fs.existsSync(real(to))) return sftp.status(id, STATUS_CODE.FAILURE);
            fs.renameSync(real(from), real(to));
            sftp.status(id, STATUS_CODE.OK);
          });
          sftp.on("REALPATH", (id, p) => sftp.name(id, [{ filename: path.posix.normalize(`/${p}`), longname: "", attrs: {} as never }]));
        });
      });
    });
  });
  return {
    start: () => new Promise<number>((r) => server.listen(0, "127.0.0.1", () => r((server.address() as AddressInfo).port))),
    stop: () => new Promise<void>((r) => server.close(() => r())),
  };
}
