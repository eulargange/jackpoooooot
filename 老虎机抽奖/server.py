"""Serve the lottery app and store its state on the local machine."""

import argparse
from datetime import datetime, timezone
import errno
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import math
import os
from pathlib import Path
import re
import shutil
import tempfile
from threading import Lock
from urllib.parse import quote, unquote
import webbrowser


ROOT = Path(__file__).resolve().parent
VERSION = "2.0.0"
JSON_TYPE = "application/json; charset=utf-8"
MIME_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".htm": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".json": JSON_TYPE,
    ".webmanifest": "application/manifest+json",
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
    ".txt": "text/plain; charset=utf-8",
}
PHOTO_EXTENSIONS = {".jpg", ".jpeg", ".png", ".gif", ".webp"}


class RequestError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def utc_now():
    return datetime.now(timezone.utc)


def decode_json(payload):
    def reject_constant(value):
        raise ValueError(f"Invalid JSON constant: {value}")

    def finite_float(value):
        number = float(value)
        if not math.isfinite(number):
            raise ValueError("JSON number is out of range")
        return number

    return json.loads(payload, parse_constant=reject_constant, parse_float=finite_float)


def read_json(path, default):
    try:
        return decode_json(path.read_text(encoding="utf-8-sig"))
    except FileNotFoundError:
        return default


def write_json(path, payload):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary_path = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w", encoding="utf-8", dir=path.parent, delete=False
        ) as temporary:
            temporary_path = Path(temporary.name)
            json.dump(payload, temporary, ensure_ascii=False, indent=2, allow_nan=False)
            temporary.write("\n")
        os.replace(temporary_path, path)
    finally:
        if temporary_path is not None:
            temporary_path.unlink(missing_ok=True)


def integer(value, default):
    if type(value) is int:
        return value
    if isinstance(value, str):
        value = value.strip()
        if not re.fullmatch(r"[+-]?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?", value):
            return default
        try:
            return int(value)
        except ValueError:
            value = float(value)
    if isinstance(value, float) and math.isfinite(value):
        return int(value)
    return default


def normalize_prizes(payload):
    if not isinstance(payload, list):
        raise RequestError(400, "Prizes must be a JSON array")
    prizes = []
    for index, prize in enumerate(payload, start=1):
        if not isinstance(prize, dict):
            raise RequestError(400, "Each prize must be a JSON object")
        blacklist = prize.get("blacklist", [])
        if not isinstance(blacklist, list) or any(
            type(entry) not in (int, str) for entry in blacklist
        ):
            raise RequestError(400, "Blacklist must be an array of integers and strings")
        name = prize.get("name")
        prizes.append({
            "id": integer(prize.get("id"), index),
            "name": str(name).strip() if name is not None else "",
            "count": max(0, integer(prize.get("count"), 0)),
            "drawCount": max(0, min(5, integer(prize.get("drawCount"), 3))),
            "blacklist": blacklist,
        })
    return prizes


class LotteryServer(ThreadingHTTPServer):
    def __init__(self, address, root=ROOT):
        self.root = Path(root).resolve()
        self.write_lock = Lock()
        super().__init__(address, LotteryHandler)

    def contained_path(self, *parts):
        path = self.root.joinpath(*parts).resolve()
        if not path.is_relative_to(self.root):
            raise RequestError(403, "Forbidden path")
        return path

    def backups(self):
        directory = self.contained_path("data", "backups")
        entries = [
            (path, path.stat()) for path in directory.glob("*.json")
            if not path.is_symlink() and path.is_file()
        ]
        return sorted(entries, key=lambda entry: (entry[1].st_mtime_ns, entry[0].name), reverse=True)

    def create_backup(self, payload):
        directory = self.contained_path("data", "backups")
        stem = utc_now().strftime("backup_%Y%m%d_%H%M%S")
        path = directory / f"{stem}.json"
        suffix = 1
        while path.exists() or path.is_symlink():
            path = directory / f"{stem}_{suffix:02d}.json"
            suffix += 1
        write_json(path, payload)
        for old_path, _ in self.backups()[30:]:
            old_path.unlink(missing_ok=True)
        return path.name


class LotteryHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        self.handle_request()

    def do_HEAD(self):
        self.handle_request()

    def do_POST(self):
        self.handle_request()

    def handle_request(self):
        try:
            # Reject conflicting browser origins before processing local writes.
            origin = self.headers.get("Origin")
            if self.command == "POST" and origin and origin != f'http://{self.headers.get("Host")}':
                raise RequestError(403, "Forbidden origin")
            path = unquote(self.path.split("?", 1)[0], errors="strict")
            if not path.startswith("/") or "\\" in path or "\x00" in path or ".." in path.split("/"):
                raise RequestError(403, "Forbidden path")
            if path.startswith("/api/"):
                self.send_json(200, self.api(path))
            elif self.command == "POST":
                raise RequestError(405, "Method not allowed")
            else:
                self.serve_static(path)
        except RequestError as error:
            self.send_json(error.status, {"error": str(error)})
        except UnicodeDecodeError:
            self.send_json(400, {"error": "Invalid path encoding"})
        except (BrokenPipeError, ConnectionResetError):
            return
        except (ValueError, OSError, RecursionError) as error:
            self.log_error("%s", error)
            self.send_json(500, {"error": "Unable to complete request"})

    def json_body(self, empty_default=None):
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if size < 0:
                raise ValueError("Negative length")
            if size == 0:
                return empty_default
            body = self.rfile.read(size)
            if len(body) != size:
                raise ValueError("Incomplete request body")
            payload = decode_json(body.decode("utf-8-sig"))
            json.dumps(payload, ensure_ascii=False).encode("utf-8")
            return payload
        except (ValueError, RecursionError):
            raise RequestError(400, "Invalid JSON body") from None

    def api(self, path):
        server = self.server
        if self.command == "POST":
            return self.write_api(path)
        if path == "/api/health":
            return {"ok": True, "version": VERSION, "server": "python", "time": utc_now().isoformat()}
        if path == "/api/prizes":
            return read_json(server.contained_path("prizes.json"), [])
        if path == "/api/state":
            return read_json(server.contained_path("data", "state.json"), {"exists": False})
        if path == "/api/backups":
            with server.write_lock:
                return [
                    {
                        "name": file.name,
                        "size": stat.st_size,
                        "updatedAt": datetime.fromtimestamp(stat.st_mtime, timezone.utc).isoformat(),
                    }
                    for file, stat in server.backups()
                ]
        if path.startswith("/api/backups/"):
            name = path[len("/api/backups/"):]
            if "/" in name or ":" in name or not name.endswith(".json"):
                raise RequestError(400, "Invalid backup name")
            with server.write_lock:
                file = server.contained_path("data", "backups") / name
                if file.is_symlink() or not file.is_file():
                    raise RequestError(404, "Backup not found")
                return read_json(file, None)
        if path == "/api/photowall":
            directory = server.contained_path("photowall")
            if not directory.is_dir():
                return []
            return [
                "/photowall/" + quote(file.name, safe="")
                for file in sorted(directory.iterdir(), key=lambda file: file.name)
                if file.suffix.lower() in PHOTO_EXTENSIONS
                and not file.is_symlink() and file.is_file()
            ]
        raise RequestError(404, "API endpoint not found")

    def write_api(self, path):
        if path not in ("/api/prizes", "/api/state", "/api/backups"):
            if path in ("/api/health", "/api/photowall") or path.startswith("/api/backups/"):
                raise RequestError(405, "Method not allowed")
            raise RequestError(404, "API endpoint not found")
        empty = object()
        payload = self.json_body(empty)
        server = self.server
        with server.write_lock:
            if path == "/api/prizes":
                prizes = normalize_prizes(payload)
                write_json(server.contained_path("prizes.json"), prizes)
                return {"ok": True, "count": len(prizes)}
            if path == "/api/state":
                if not isinstance(payload, dict):
                    raise RequestError(400, "State must be a JSON object")
                updated_at = utc_now().isoformat()
                write_json(server.contained_path("data", "state.json"), {**payload, "updatedAt": updated_at})
                return {"ok": True, "updatedAt": updated_at}
            if payload is empty:
                payload = {
                    "state": read_json(server.contained_path("data", "state.json"), {"exists": False}),
                    "prizes": read_json(server.contained_path("prizes.json"), []),
                }
            return {"ok": True, "name": server.create_backup(payload)}

    def send_json(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False, allow_nan=False).encode("utf-8")
        self.send_headers(status, JSON_TYPE, len(body), no_store=True)
        if self.command != "HEAD":
            self.wfile.write(body)

    def send_headers(self, status, content_type, size, no_store=False):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(size))
        self.send_header("X-Content-Type-Options", "nosniff")
        if no_store:
            self.send_header("Cache-Control", "no-store")
        self.end_headers()

    def serve_static(self, request_path):
        if ":" in request_path:
            raise RequestError(403, "Forbidden path")
        parts = [part for part in request_path.split("/") if part and part != "."]
        if parts and parts[0].casefold() == "data":
            raise RequestError(403, "Forbidden path")
        path = self.server.contained_path(*parts)
        if path.is_dir():
            path = self.server.contained_path(*parts, "index.html")
        resolved_parts = path.relative_to(self.server.root).parts
        if resolved_parts and resolved_parts[0].casefold() == "data":
            raise RequestError(403, "Forbidden path")
        if not path.is_file():
            raise RequestError(404, "File not found")
        with path.open("rb") as source:
            size = os.fstat(source.fileno()).st_size
            mime_type = MIME_TYPES.get(path.suffix.lower(), "application/octet-stream")
            self.send_headers(200, mime_type, size, no_store=path.name == "prizes.json")
            if self.command != "HEAD":
                shutil.copyfileobj(source, self.wfile)


def open_server(host, port):
    for candidate in range(port, min(port + 50, 65535) + 1):
        try:
            return LotteryServer((host, candidate))
        except OSError as error:
            if error.errno not in (errno.EADDRINUSE, 10048):
                raise
    raise OSError(f"No available port in range {port}-{min(port + 50, 65535)}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8099)
    parser.add_argument("--no-browser", action="store_true")
    args = parser.parse_args()
    if not 0 <= args.port <= 65535:
        parser.error("--port must be in the range 0-65535")
    try:
        server = open_server(args.host, args.port)
    except OSError as error:
        parser.exit(1, f"{error}\n")
    with server:
        browser_host = "127.0.0.1" if args.host == "0.0.0.0" else args.host
        url = f"http://{browser_host}:{server.server_port}/"
        print(f"Server running at: {url}", flush=True)
        if not args.no_browser:
            try:
                webbrowser.open(url)
            except (OSError, webbrowser.Error):
                pass
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
