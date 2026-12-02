fromjson?
| objects
| select(.msg == "request failed" or .msg == "request completed")
| {time, reqId, method, route, statusCode, elapsedMs, errorType, errorCode}
| with_entries(select(.value != null))
