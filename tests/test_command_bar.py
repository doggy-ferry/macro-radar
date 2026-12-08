import unittest

from views.command_bar import COMPANY_TAB, parse_command


class CommandTests(unittest.TestCase):
    def test_company_code_with_ticker_in_either_order(self):
        for text in ("dcf msft", "MSFT DCF"):
            result = parse_command(text)
            self.assertEqual(result["tab"], COMPANY_TAB)
            self.assertEqual((result["state"]["company_view"], result["state"]["company_ticker"]), ("DCF", "MSFT"))

    def test_panel_codes(self):
        self.assertEqual(parse_command("YCRV"), {"tab": "09  FIXED INCOME", "state": {}})
        self.assertEqual(parse_command("GP BRK.B")["state"]["single_ticker"], "BRK-B")

    def test_xray_and_flow_codes(self):
        self.assertEqual(parse_command("XRAY smh")["state"], {"load_etf_xray": True, "xray_etf": "SMH"})
        self.assertEqual(parse_command("PORT")["state"], {"load_portfolio_xray": True})
        self.assertEqual(parse_command("FLOW")["tab"], "03  HEAT MAPS")

    def test_bare_ticker_depends_on_membership(self):
        self.assertEqual(parse_command("AAPL", {"AAPL"})["tab"], COMPANY_TAB)
        self.assertEqual(parse_command("QQQ", {"AAPL"})["tab"], "05  TECHNICALS")

    def test_unknown(self):
        self.assertIsNone(parse_command("what is this"))
        self.assertIsNone(parse_command("AAPL MSFT"))
        self.assertIsNone(parse_command("   "))


if __name__ == "__main__":
    unittest.main()
