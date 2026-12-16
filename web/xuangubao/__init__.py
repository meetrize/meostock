"""选股宝 flash-api 同源代理辅助包。"""

from .client import pct_to_percent
from .gate import XgbDisabledError, get_status, is_enabled, set_enabled
from .indicator import ALLOWED_INDICATOR_FIELDS, fetch_market_indicator
from .pools import POOL_NAMES, fetch_pool_items
from .surge import fetch_surge_plates, fetch_surge_stocks

__all__ = [
    "pct_to_percent",
    "POOL_NAMES",
    "fetch_pool_items",
    "fetch_surge_plates",
    "fetch_surge_stocks",
    "ALLOWED_INDICATOR_FIELDS",
    "fetch_market_indicator",
    "XgbDisabledError",
    "get_status",
    "is_enabled",
    "set_enabled",
]
