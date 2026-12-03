"""The React Native native module for the Node.js tests: one JSON request per line on stdin goes
through nexpdf_invoke (as ios/NexPdf.m and the Android module do) and its JSON reply is written
as one line on stdout, in order. Usage: python3 invoke_host.py <path to libnexpdf_ffi>.

The TSA callback works as on a device: a line {"tsa_enabled":bool,"timeout_ms":n} registers (or
clears) nexpdf_set_tsa_callback and is answered {"ok":true}; while an engine call needs a
time-stamp, the callback (on the engine thread) writes the event line
{"event":"NexPdfTsaRequest","id":n,"request":base64} and waits, up to the timeout, for a line
{"resolve_tsa":n,"response":base64|null,"error":str|null} (which gets no reply). Other lines
that arrive meanwhile wait their turn, as on the native work queue."""
import base64
import ctypes
import json
import queue
import sys
import threading

lib = ctypes.CDLL(sys.argv[1])
lib.nexpdf_invoke.restype = ctypes.c_void_p
lib.nexpdf_invoke.argtypes = [ctypes.c_char_p]
lib.nexpdf_free_string.argtypes = [ctypes.c_void_p]

TSA_CB = ctypes.CFUNCTYPE(ctypes.c_int32, ctypes.POINTER(ctypes.c_uint8), ctypes.c_size_t, ctypes.c_void_p,
                          ctypes.POINTER(ctypes.POINTER(ctypes.c_uint8)), ctypes.POINTER(ctypes.c_size_t))
lib.nexpdf_set_tsa_callback.restype = None
lib.nexpdf_set_tsa_callback.argtypes = [TSA_CB, ctypes.c_void_p]

out_lock = threading.Lock()


def emit(line: bytes):
    with out_lock:
        # JSON never holds a raw newline inside a string, so one reply is one line.
        sys.stdout.buffer.write(line.replace(b"\n", b" ") + b"\n")
        sys.stdout.buffer.flush()


calls: "queue.Queue[bytes | None]" = queue.Queue()
answers = {}
answers_cv = threading.Condition()
state = {"next": 0, "timeout": 60.0, "keep": None, "cb": None}


def reader():
    for line in sys.stdin.buffer:
        line = line.strip()
        if not line:
            continue
        if line.startswith(b'{"resolve_tsa"'):
            msg = json.loads(line)
            with answers_cv:
                answers[msg["resolve_tsa"]] = msg
                answers_cv.notify_all()
        else:
            calls.put(line)
    calls.put(None)


def tsa(request, length, _user, out_token, out_len):
    state["next"] += 1
    rid = state["next"]
    emit(json.dumps({"event": "NexPdfTsaRequest", "id": rid,
                     "request": base64.b64encode(ctypes.string_at(request, length)).decode()}).encode())
    with answers_cv:
        if not answers_cv.wait_for(lambda: rid in answers, timeout=state["timeout"]):
            return 4
        msg = answers.pop(rid)
    if msg.get("error"):
        return 1
    data = base64.b64decode(msg.get("response") or "")
    if not data:
        return 2
    buf = (ctypes.c_uint8 * len(data)).from_buffer_copy(data)
    state["keep"] = buf  # NexPDF copies it on return; kept until the next answer
    out_token[0] = ctypes.cast(buf, ctypes.POINTER(ctypes.c_uint8))
    out_len[0] = len(data)
    return 0


threading.Thread(target=reader, daemon=True).start()
while True:
    line = calls.get()
    if line is None:
        break
    if line.startswith(b'{"tsa_enabled"'):
        msg = json.loads(line)
        if msg["tsa_enabled"]:
            state["timeout"] = max(msg.get("timeout_ms") or 60000, 1) / 1000
            state["cb"] = TSA_CB(tsa)
            lib.nexpdf_set_tsa_callback(state["cb"], None)
        else:
            lib.nexpdf_set_tsa_callback(TSA_CB(), None)
        emit(b'{"ok":true}')
        continue
    p = lib.nexpdf_invoke(line)
    out = ctypes.string_at(p)
    lib.nexpdf_free_string(p)
    emit(out)
