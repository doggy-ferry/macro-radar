import unittest

import pandas as pd

import macro_data as md

HTML = """<span style="font-weight: bold;">Thursday December 10, 2026</span>
<td nowrap>  7:30 am </td><td><a href="/release?rid=10">Consumer Price Index</a></td>
<span style="font-weight: bold;">Wednesday December 16, 2026</span>
<td nowrap></td><td><a href="/release?rid=10">Consumer Price Index</a></td>"""


class ReleaseCalendarTests(unittest.TestCase):
    def test_central_time_becomes_eastern(self):
        self.assertEqual(md.parse_release_dates(HTML), [pd.Timestamp("2026-12-10 08:30"), pd.Timestamp("2026-12-16")])

    def test_only_today_and_later_are_listed(self):
        table = md.upcoming_releases({10: md.parse_release_dates(HTML)}, pd.Timestamp("2026-12-11"))
        self.assertEqual(table["Days away"].tolist(), [5])
        self.assertTrue(md.upcoming_releases({}, pd.Timestamp("2026-12-11")).empty)


if __name__ == "__main__":
    unittest.main()
