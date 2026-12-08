"""GICS sector rotation built from constituent prices (levels L1-L4, cap or equal weighted).

The hierarchy below is a working table covering the sub-industries present in the constituent file;
it is not the licensed GICS Direct product. Current membership is applied over the whole window.

Method (as documented by the reference page):
  * each group is a daily cap- or equal-weighted return index of its members (cap weights drift with price);
  * RS is measured against the aggregate of the SAME universe and weighting;
  * ranking windows are 21/63/126/252 trading days;
  * the rotation graph uses weekly RS: RS-Ratio = RS / 10-week mean, RS-Momentum = RS-Ratio / 4-week mean.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

# industry group -> industry -> sub-industries
HIERARCHY = {
    "Energy": {"Energy Equipment & Services": ["Oil & Gas Equipment & Services", "Oil & Gas Drilling"],
               "Oil, Gas & Consumable Fuels": ["Integrated Oil & Gas", "Oil & Gas Exploration & Production", "Oil & Gas Refining & Marketing",
                                               "Oil & Gas Storage & Transportation", "Coal & Consumable Fuels"]},
    "Materials": {"Chemicals": ["Commodity Chemicals", "Diversified Chemicals", "Fertilizers & Agricultural Chemicals", "Industrial Gases", "Specialty Chemicals"],
                  "Construction Materials": ["Construction Materials"],
                  "Containers & Packaging": ["Metal, Glass & Plastic Containers", "Paper & Plastic Packaging Products & Materials"],
                  "Metals & Mining": ["Aluminum", "Diversified Metals & Mining", "Copper", "Gold", "Steel", "Silver", "Precious Metals & Minerals"],
                  "Paper & Forest Products": ["Forest Products", "Paper Products"]},
    "Capital Goods": {"Aerospace & Defense": ["Aerospace & Defense"], "Building Products": ["Building Products"],
                      "Construction & Engineering": ["Construction & Engineering"],
                      "Electrical Equipment": ["Electrical Components & Equipment", "Heavy Electrical Equipment"],
                      "Industrial Conglomerates": ["Industrial Conglomerates"],
                      "Machinery": ["Construction Machinery & Heavy Transportation Equipment", "Agricultural & Farm Machinery",
                                    "Industrial Machinery & Supplies & Components"],
                      "Trading Companies & Distributors": ["Trading Companies & Distributors"]},
    "Commercial & Professional Services": {"Commercial Services & Supplies": ["Commercial Printing", "Environmental & Facilities Services",
                                                                            "Office Services & Supplies", "Diversified Support Services", "Security & Alarm Services"],
                                           "Professional Services": ["Human Resource & Employment Services", "Research & Consulting Services",
                                                                     "Data Processing & Outsourced Services"]},
    "Transportation": {"Air Freight & Logistics": ["Air Freight & Logistics"], "Passenger Airlines": ["Passenger Airlines"],
                       "Marine Transportation": ["Marine Transportation"],
                       "Ground Transportation": ["Rail Transportation", "Cargo Ground Transportation", "Passenger Ground Transportation"],
                       "Transportation Infrastructure": ["Airport Services", "Highways & Railtracks", "Marine Ports & Services"]},
    "Automobiles & Components": {"Automobile Components": ["Automotive Parts & Equipment", "Tires & Rubber"],
                                 "Automobiles": ["Automobile Manufacturers", "Motorcycle Manufacturers"]},
    "Consumer Durables & Apparel": {"Household Durables": ["Consumer Electronics", "Home Furnishings", "Homebuilding", "Household Appliances", "Housewares & Specialties"],
                                    "Leisure Products": ["Leisure Products"],
                                    "Textiles, Apparel & Luxury Goods": ["Apparel, Accessories & Luxury Goods", "Footwear", "Textiles"]},
    "Consumer Services": {"Hotels, Restaurants & Leisure": ["Casinos & Gaming", "Hotels, Resorts & Cruise Lines", "Leisure Facilities", "Restaurants"],
                          "Diversified Consumer Services": ["Education Services", "Specialized Consumer Services"]},
    "Consumer Discretionary Distribution & Retail": {"Distributors": ["Distributors"], "Broadline Retail": ["Broadline Retail"],
                                                     "Specialty Retail": ["Apparel Retail", "Computer & Electronics Retail", "Home Improvement Retail",
                                                                          "Other Specialty Retail", "Automotive Retail", "Homefurnishing Retail"]},
    "Consumer Staples Distribution & Retail": {"Consumer Staples Distribution & Retail": ["Drug Retail", "Food Distributors", "Food Retail",
                                                                                         "Consumer Staples Merchandise Retail"]},
    "Food, Beverage & Tobacco": {"Beverages": ["Brewers", "Distillers & Vintners", "Soft Drinks & Non-alcoholic Beverages"],
                                 "Food Products": ["Agricultural Products & Services", "Packaged Foods & Meats"], "Tobacco": ["Tobacco"]},
    "Household & Personal Products": {"Household Products": ["Household Products"], "Personal Care Products": ["Personal Care Products"]},
    "Health Care Equipment & Services": {"Health Care Equipment & Supplies": ["Health Care Equipment", "Health Care Supplies"],
                                         "Health Care Providers & Services": ["Health Care Distributors", "Health Care Services", "Health Care Facilities", "Managed Health Care"],
                                         "Health Care Technology": ["Health Care Technology"]},
    "Pharmaceuticals, Biotechnology & Life Sciences": {"Biotechnology": ["Biotechnology"], "Pharmaceuticals": ["Pharmaceuticals"],
                                                       "Life Sciences Tools & Services": ["Life Sciences Tools & Services"]},
    "Banks": {"Banks": ["Diversified Banks", "Regional Banks"]},
    "Financial Services": {"Financial Services": ["Diversified Financial Services", "Multi-Sector Holdings", "Specialized Finance",
                                                  "Commercial & Residential Mortgage Finance", "Transaction & Payment Processing Services"],
                           "Consumer Finance": ["Consumer Finance"],
                           "Capital Markets": ["Asset Management & Custody Banks", "Investment Banking & Brokerage", "Diversified Capital Markets",
                                               "Financial Exchanges & Data"],
                           "Mortgage REITs": ["Mortgage REITs"]},
    "Insurance": {"Insurance": ["Insurance Brokers", "Life & Health Insurance", "Multi-line Insurance", "Property & Casualty Insurance", "Reinsurance"]},
    "Software & Services": {"IT Services": ["IT Consulting & Other Services", "Internet Services & Infrastructure"],
                            "Software": ["Application Software", "Systems Software"]},
    "Technology Hardware & Equipment": {"Communications Equipment": ["Communications Equipment"],
                                        "Technology Hardware, Storage & Peripherals": ["Technology Hardware, Storage & Peripherals"],
                                        "Electronic Equipment, Instruments & Components": ["Electronic Equipment & Instruments", "Electronic Components",
                                                                                           "Electronic Manufacturing Services", "Technology Distributors"]},
    "Semiconductors & Semiconductor Equipment": {"Semiconductors & Semiconductor Equipment": ["Semiconductor Materials & Equipment", "Semiconductors"]},
    "Telecommunication Services": {"Diversified Telecommunication Services": ["Alternative Carriers", "Integrated Telecommunication Services"],
                                   "Wireless Telecommunication Services": ["Wireless Telecommunication Services"]},
    "Media & Entertainment": {"Media": ["Advertising", "Broadcasting", "Cable & Satellite", "Publishing"],
                              "Entertainment": ["Movies & Entertainment", "Interactive Home Entertainment"],
                              "Interactive Media & Services": ["Interactive Media & Services"]},
    "Utilities": {"Electric Utilities": ["Electric Utilities"], "Gas Utilities": ["Gas Utilities"], "Multi-Utilities": ["Multi-Utilities"],
                  "Water Utilities": ["Water Utilities"],
                  "Independent Power and Renewable Electricity Producers": ["Independent Power Producers & Energy Traders", "Renewable Electricity"]},
    "Equity Real Estate Investment Trusts (REITs)": {"Equity REITs": ["Diversified REITs", "Industrial REITs", "Hotel & Resort REITs", "Office REITs",
                                                                      "Health Care REITs", "Multi-Family Residential REITs", "Single-Family Residential REITs",
                                                                      "Retail REITs", "Other Specialized REITs", "Self-Storage REITs", "Telecom Tower REITs",
                                                                      "Timber REITs", "Data Center REITs"]},
    "Real Estate Management & Development": {"Real Estate Management & Development": ["Diversified Real Estate Activities", "Real Estate Operating Companies",
                                                                                      "Real Estate Development", "Real Estate Services"]},
}
SUB_TO_PATH = {sub: (group, industry) for group, industries in HIERARCHY.items() for industry, subs in industries.items() for sub in subs}
LEVELS = {"L1": "Sector", "L2": "Industry group", "L3": "Industry", "L4": "Sub-industry"}
WINDOWS = {"1M": 21, "3M": 63, "6M": 126, "12M": 252}


def classify(members: pd.DataFrame) -> pd.DataFrame:
    """Add L1..L4 columns to a frame with 'sector' and 'sub_industry' columns."""
    out = members.copy()
    paths = out["sub_industry"].map(SUB_TO_PATH)
    out["L1"] = out["sector"]
    out["L2"] = [path[0] if isinstance(path, tuple) else "Unmapped" for path in paths]
    out["L3"] = [path[1] if isinstance(path, tuple) else "Unmapped" for path in paths]
    out["L4"] = out["sub_industry"]
    return out


def cap_weights(closes: pd.DataFrame, weights: pd.Series) -> pd.DataFrame:
    """Prior-day weights of a held basket: today's index weight scaled back by each member's price path.

    Holding weights constant at today's values would rebalance daily towards recent winners' current size
    and visibly biases multi-month returns; letting them drift with price reproduces a cap-weighted index.
    """
    filled = closes.ffill()
    units = weights.reindex(closes.columns).fillna(0.0) / filled.iloc[-1]
    return filled.shift(1).mul(units, axis=1).iloc[1:]


def group_index(returns: pd.DataFrame, weights: pd.DataFrame | None) -> pd.Series:
    """Daily return index (base 1.0). `weights` is a per-day panel from cap_weights, or None for equal weight."""
    if weights is None:
        daily = returns.mean(axis=1)
    else:
        w = weights.reindex(index=returns.index, columns=returns.columns).where(returns.notna())
        daily = returns.mul(w).sum(axis=1, min_count=1) / w.sum(axis=1, min_count=1).replace(0, np.nan)
    return (1 + daily.fillna(0.0)).cumprod()


def weekly_rrg(strength: pd.Series) -> pd.DataFrame:
    weekly = strength.groupby(strength.index.to_period("W-FRI")).tail(1)
    ratio = 100 * weekly / weekly.rolling(10, min_periods=10).mean()
    momentum = 100 * ratio / ratio.rolling(4, min_periods=4).mean()
    return pd.DataFrame({"rs_ratio": ratio, "rs_momentum": momentum}).dropna()


def quadrant(ratio: float, momentum: float) -> str:
    if not np.isfinite(ratio) or not np.isfinite(momentum):
        return "N/A"
    if ratio >= 100:
        return "LEADING" if momentum >= 100 else "WEAKENING"
    return "IMPROVING" if momentum >= 100 else "LAGGING"


def rotation(closes: pd.DataFrame, members: pd.DataFrame, level: str = "L1", cap_weighted: bool = True,
             min_names: int = 3) -> dict:
    """members: indexed by symbol with 'sector', 'sub_industry', 'weight'.

    Returns {"table": ranking, "strength": {group: RS index}, "trails": {group: weekly RRG frame},
    "members": {group: [symbols]}, "names_used": int}.
    """
    available = [s for s in members.index if s in closes and closes[s].notna().sum() > 1]
    empty = {"table": pd.DataFrame(), "strength": {}, "trails": {}, "members": {}, "names_used": len(available)}
    if not available:
        return empty
    info = classify(members.loc[available])
    returns = closes[available].pct_change(fill_method=None).iloc[1:]
    weights = cap_weights(closes[available], info["weight"]) if cap_weighted else None
    aggregate = group_index(returns, weights)
    rows, strength_map, trails, groups = [], {}, {}, {}
    for name, block in info.groupby(level):
        symbols = list(block.index)
        if len(symbols) < min_names or name == "Unmapped":
            continue
        index = group_index(returns[symbols], weights)
        strength = index / aggregate
        trail = weekly_rrg(strength)
        row = {"Group": name, "N": len(symbols)}
        for label, window in WINDOWS.items():
            ok = len(strength) > window
            row[f"RS {label}"] = float((strength.iloc[-1] / strength.iloc[-1 - window] - 1) * 100) if ok else np.nan
        if len(index) > 63:
            member_change = closes[symbols].ffill(limit=2).iloc[-1] / closes[symbols].ffill(limit=2).iloc[-64] - 1
            row["Breadth 3M (%)"] = float((member_change.dropna() > 0).mean() * 100)
        else:
            row["Breadth 3M (%)"] = np.nan
        last = trail.iloc[-1] if not trail.empty else None
        row["Quadrant"] = quadrant(last["rs_ratio"], last["rs_momentum"]) if last is not None else "N/A"
        rows.append(row)
        strength_map[name], trails[name], groups[name] = strength, trail, symbols
    table = pd.DataFrame(rows)
    if not table.empty:
        table = table.sort_values("RS 3M", ascending=False).reset_index(drop=True)
    return {"table": table, "strength": strength_map, "trails": trails, "members": groups, "names_used": len(available)}
