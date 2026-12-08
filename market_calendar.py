"""NYSE full-day holidays and 13:00 ET early closes, derived from the exchange's published rules.

Covers the regular rule-based calendar only; unscheduled closures (national days of mourning,
emergencies) cannot be predicted and are not included.
"""
from __future__ import annotations

from datetime import date, time, timedelta
from functools import lru_cache

REGULAR_CLOSE = time(16, 0)
EARLY_CLOSE = time(13, 0)


def _nth_weekday(year: int, month: int, weekday: int, n: int) -> date:
    first = date(year, month, 1)
    return first + timedelta(days=(weekday - first.weekday()) % 7 + 7 * (n - 1))


def _last_weekday(year: int, month: int, weekday: int) -> date:
    last = date(year + (month == 12), month % 12 + 1, 1) - timedelta(days=1)
    return last - timedelta(days=(last.weekday() - weekday) % 7)


def _easter(year: int) -> date:
    a, b, c = year % 19, year // 100, year % 100
    d, e = b // 4, b % 4
    g = (8 * b + 13) // 25
    h = (19 * a + b - d - g + 15) % 30
    i, k = c // 4, c % 4
    L = (32 + 2 * e + 2 * i - h - k) % 7
    m = (a + 11 * h + 19 * L) // 433
    month = (h + L - 7 * m + 90) // 25
    return date(year, month, (h + L - 7 * m + 33 * month + 19) % 32)


def _observed(day: date) -> date:
    """Saturday holidays move to Friday, Sunday holidays to Monday."""
    if day.weekday() == 5:
        return day - timedelta(days=1)
    return day + timedelta(days=1) if day.weekday() == 6 else day


@lru_cache(maxsize=32)
def nyse_holidays(year: int) -> dict[date, str]:
    new_year = date(year, 1, 1)
    days = {
        _nth_weekday(year, 1, 0, 3): "Martin Luther King Jr. Day",
        _nth_weekday(year, 2, 0, 3): "Washington's Birthday",
        _easter(year) - timedelta(days=2): "Good Friday",
        _last_weekday(year, 5, 0): "Memorial Day",
        _observed(date(year, 6, 19)): "Juneteenth",
        _observed(date(year, 7, 4)): "Independence Day",
        _nth_weekday(year, 9, 0, 1): "Labor Day",
        _nth_weekday(year, 11, 3, 4): "Thanksgiving",
        _observed(date(year, 12, 25)): "Christmas",
    }
    # NYSE does not close on the preceding Friday when New Year's Day falls on a Saturday.
    if new_year.weekday() != 5:
        days[_observed(new_year)] = "New Year's Day"
    return days


def is_trading_day(day: date) -> bool:
    return day.weekday() < 5 and day not in nyse_holidays(day.year)


def close_time(day: date) -> time:
    """13:00 ET on the day after Thanksgiving, Christmas Eve and July 3 when those are trading days."""
    early = {_nth_weekday(day.year, 11, 3, 4) + timedelta(days=1), date(day.year, 12, 24)}
    if date(day.year, 7, 4).weekday() < 5:
        early.add(date(day.year, 7, 3))
    return EARLY_CLOSE if is_trading_day(day) and day in early else REGULAR_CLOSE


def next_trading_day(day: date) -> date:
    day += timedelta(days=1)
    while not is_trading_day(day):
        day += timedelta(days=1)
    return day


def previous_trading_day(day: date) -> date:
    day -= timedelta(days=1)
    while not is_trading_day(day):
        day -= timedelta(days=1)
    return day


def sessions_behind(observed: date, last_completed: date) -> int:
    """Completed trading sessions after `observed` up to and including `last_completed`."""
    count, day = 0, observed
    while day < last_completed:
        day += timedelta(days=1)
        count += is_trading_day(day)
    return count
