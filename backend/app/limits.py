"""Limits on how often one person or address can do something.

Counts are kept in memory, so they start again when the server does and only
work with a single server process, which is how AidFlow runs. A whole shelter
can share one internet address, so the per-address limits are generous, and
AIDFLOW_LIMIT_SCALE raises them all for a very large event.
"""

from __future__ import annotations

import ipaddress
import threading
import time
from collections import deque
from typing import Deque, Dict, Tuple

from fastapi import HTTPException, Request, status

from .config import settings

HOUR = 60 * 60

# What one internet address may do: (how many, in how many seconds).
PER_ADDRESS: Dict[str, Tuple[int, int]] = {
    "guest": (60, HOUR),
    "request": (40, HOUR),
    "photo": (150, HOUR),
    "code": (15, HOUR),
    "forgot": (10, HOUR),
    "reset": (15, 15 * 60),
    "shelter": (10, HOUR),
}


class Window:
    """Counts events per key over a sliding window."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._events: Dict[str, Deque[float]] = {}
        self._expiry: Dict[str, float] = {}
        self._swept = 0.0

    def _recent(self, key: str, seconds: int, now: float) -> Deque[float]:
        events = self._events.get(key)
        if events is None:
            return deque()
        while events and now - events[0] >= seconds:
            events.popleft()
        return events

    def _sweep(self, now: float) -> None:
        if now - self._swept < 60:
            return
        self._swept = now
        for key in [k for k, t in self._expiry.items() if t <= now]:
            self._events.pop(key, None)
            self._expiry.pop(key, None)

    def _add(self, key: str, seconds: int, now: float) -> None:
        self._events.setdefault(key, deque()).append(now)
        self._expiry[key] = now + seconds

    def count(self, key: str, seconds: int) -> int:
        with self._lock:
            return len(self._recent(key, seconds, time.monotonic()))

    def add(self, key: str, seconds: int) -> None:
        now = time.monotonic()
        with self._lock:
            self._sweep(now)
            self._add(key, seconds, now)

    def take(self, key: str, limit: int, seconds: int) -> bool:
        """Counts one event unless the limit is already reached."""
        now = time.monotonic()
        with self._lock:
            self._sweep(now)
            if len(self._recent(key, seconds, now)) >= limit:
                return False
            self._add(key, seconds, now)
            return True

    def clear(self, key: str) -> None:
        with self._lock:
            self._events.pop(key, None)
            self._expiry.pop(key, None)

    def reset(self) -> None:
        with self._lock:
            self._events.clear()
            self._expiry.clear()


window = Window()


def address(request: Request) -> str:
    """The caller's network address. Uvicorn has already swapped in the real
    one from a proxy it trusts. One home gets a whole IPv6 /64, so those count
    as one address."""
    host = request.client.host if request.client else ""
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return host
    if ip.version == 6:
        if ip.ipv4_mapped:
            return str(ip.ipv4_mapped)
        return str(ipaddress.ip_network(f"{ip}/64", strict=False).network_address)
    return host


def limit(request: Request, what: str, message: str) -> None:
    """Raises 429 once this address has done `what` too often."""
    most, seconds = PER_ADDRESS[what]
    most = max(1, round(most * settings.limit_scale))
    if not window.take(f"{what}:{address(request)}", most, seconds):
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, message)
