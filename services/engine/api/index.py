"""Vercel Hobby Python ASGI entrypoint exporting the slim FastAPI app."""

from redline_engine.api import app

__all__ = ["app"]
