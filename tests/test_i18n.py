import unittest
from unittest import mock

import i18n


class TranslateTests(unittest.TestCase):
    def setUp(self):
        patcher = mock.patch.object(i18n, "is_zh", return_value=True)
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_exact_bold_prefix_and_segments(self):
        self.assertEqual(i18n.tr("Risk contribution"), "风险贡献")
        self.assertEqual(i18n.tr("**Risk contribution**"), "**风险贡献**")
        self.assertEqual(i18n.tr("### ◈ QUANT CONTROLS"), "### ◈ 量化控制台")
        self.assertEqual(i18n.tr("Treasury Yields · 1Y"), "国债收益率 · 1年")
        self.assertEqual(i18n.tr("Sector Performance & Contribution · XLK"), "板块表现与贡献 · XLK")

    def test_css_uppercased_titles_and_patterns(self):
        self.assertEqual(i18n.tr("Global Market Pulse"), "全球行情脉搏")
        self.assertEqual(i18n.tr("Awaiting issuer shares: SOXL"), "等待发行商份额：SOXL")
        self.assertEqual(i18n.tr("2026-12-09 07:17 ET · until open 02h 12m"), "2026-12-09 07:17 美东 · 距开盘 02h 12m")

    def test_unknown_text_and_values_pass_through(self):
        for text in ("SPY", "Something nobody translated", "", "已经是中文"):
            self.assertEqual(i18n.tr(text), text)
        self.assertEqual(i18n.tr(42), 42)

    def test_english_mode_changes_nothing(self):
        with mock.patch.object(i18n, "is_zh", return_value=False):
            self.assertEqual(i18n.tr("Risk contribution"), "Risk contribution")

    def test_every_tab_label_has_a_chinese_name(self):
        for label in ("00  BRIEFING", "13  COMPANY RESEARCH", "14  REBALANCING", "10  ETF X-RAY"):
            self.assertNotEqual(i18n.tr(label), label)


if __name__ == "__main__":
    unittest.main()
