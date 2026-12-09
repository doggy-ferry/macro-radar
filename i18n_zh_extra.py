"""Chinese UI text for panels added after the original Chinese build. Keys are the exact English strings in the code;
ticker symbols, units and other text that reads the same in both languages are left out on purpose."""

EXTRA = {
    # tabs
    "00  BRIEFING": "00  每日简报", "01  SECTOR & THEMES RRG": "01  板块与主题 RRG", "02  MARKETS & BREADTH": "02  市场与宽度",
    "03  HEAT MAPS": "03  热力图", "04  MACRO & COMMODITIES": "04  宏观与商品", "05  TECHNICALS": "05  技术面",
    "06  REGIME & PATTERN": "06  市场状态与形态", "07  PRIMARY ETF FLOW": "07  ETF 一级市场流量", "08  CIRCUIT BREAKERS": "08  熔断开关",
    "09  FIXED INCOME": "09  固定收益", "10  ETF X-RAY": "10  ETF 透视", "11  MACRO DEEP DIVE": "11  宏观深度",
    "12  EVENT PULSE": "12  事件脉搏", "13  COMPANY RESEARCH": "13  个股研究", "14  REBALANCING": "14  再平衡",
    "INDEX DASHBOARD": "指数面板", "MARKET BREADTH TAPE": "市场宽度榜", "NDX LEADERS": "纳指龙头", "SECTOR MATRIX": "板块矩阵",
    # sidebar and controls
    "QUANT CONTROLS": "量化控制台", "Research cache 15 minutes · live pulse cache 45 seconds": "研究缓存 15 分钟 · 实时行情缓存 45 秒",
    "Live pulse · 60s partial refresh": "实时行情 · 每 60 秒局部刷新",
    "Refreshes only Global Market Pulse; heavy RRG and macro requests remain cached.": "只刷新顶部全球行情条；RRG 和宏观等重型请求仍走缓存。",
    "RRG tail · trading days": "RRG 尾迹 · 交易日", "RS horizon": "相对强弱周期", "Z-score window": "Z 分数窗口",
    "Refresh after checking the network. Yahoo Finance may temporarily rate-limit requests.": "请检查网络后刷新；Yahoo Finance 可能临时限流。",
    "SPY 500 · A/D/U/M": "标普500 · 涨/跌/平/缺", "NDX SAMPLE · A / D / U": "纳指样本 · 涨/跌/平",
    "Alert push settings": "警报推送设置", "Webhook type": "Webhook 类型", "Discord Webhook": "Discord Webhook", "Telegram Bot": "Telegram 机器人",
    "Generic Webhook": "通用 Webhook", "Bot Token": "机器人令牌", "Chat ID": "聊天 ID", "Webhook URL": "Webhook 地址",
    "Command": "命令", "Command (Ctrl+K): VAL AAPL · GP QQQ · YCRV · MACRO …": "命令（Ctrl+K）：VAL AAPL · GP QQQ · YCRV · MACRO …",
    # tab 00 / 01
    "DAILY COMMAND CENTER": "每日指挥中心", "QUANT DIAGNOSTIC": "量化诊断", "Daily Quantitative Diagnostic": "每日量化诊断",
    "A compact synthesis of leadership, systemic risk and verified primary-market activity.": "领涨板块、系统性风险与已验证一级市场活动的精简汇总。",
    "ALERT CENTER": "警报中心", "EARLY AMBUSH RADAR": "早期埋伏雷达", "CONVERGENCE MATRIX": "共振矩阵",
    "Dual-Track Price / Flow Matrix": "价格 / 资金流双轨矩阵",
    "Dollar values in USD millions. N/A means issuer-share continuity is insufficient to infer primary-market creation or redemption.":
        "金额单位为百万美元。N/A 表示发行商份额数据不连续，无法推断一级市场申购或赎回。",
    "RELATIVE STRENGTH": "相对强弱", "TACTICAL STOCK RADAR": "个股战术雷达", "SECTOR SCOREBOARD": "板块记分牌",
    "Sector & Semiconductor ETF Regime Matrix": "行业与半导体 ETF 状态矩阵",
    "Relative to SPY across 20 / 50 / 200-day moving-average structures.": "相对 SPY，按 20 / 50 / 200 日均线结构划分。",
    "Sort regime": "按状态排序", "Default sector order": "默认板块顺序", "Strong → Weak": "强 → 弱", "Weak → Strong": "弱 → 强",
    "DUAL-RRG CONVERGENCE": "双 RRG 共振", "RRG Benchmark": "RRG 基准", "PRICE RRG": "价格 RRG", "FLOW RRG": "资金流 RRG",
    "RRG frequency": "RRG 频率", "Daily": "日频", "Weekly (10w / 4w)": "周频（10周 / 4周）",
    "Weekly: RS-Ratio = RS / 10-week mean, RS-Momentum = RS-Ratio / 4-week mean; the tail slider counts weeks. Applies to this chart only; signals and tables stay daily.":
        "周频：RS-Ratio = RS ÷ 10 周均值，RS-Momentum = RS-Ratio ÷ 4 周均值；尾迹滑块按周计。仅作用于此图，信号和表格仍为日频。",
    "GICS SECTOR ROTATION": "GICS 板块轮动", "Constituent-Built Relative Strength · L1 to L4": "成分股合成相对强弱 · L1 至 L4",
    "Cap- or equal-weighted group indices from S&P 500 members, measured against the same universe.": "用标普500成分股合成的市值或等权分组指数，对照同一样本整体衡量。",
    "Level": "层级", "L1 sector → L4 sub-industry": "L1 板块 → L4 子行业", "Weighting": "加权方式", "Cap": "市值", "Equal": "等权",
    "Lookback": "回看", "Path": "路径", "Arrows": "箭头", "Tails": "尾迹", "Trace groups in bold": "加粗显示所选分组", "Min names": "最少成分数",
    "RS ranking — click a header to sort": "相对强弱排名 — 点击表头排序",
    "Working GICS table (not GICS Direct); current membership over the whole window.": "自建 GICS 对照表（非 GICS Direct）；整个窗口使用当前成分。",
    "No group has enough members with price history for these settings.": "按当前设置，没有任何分组有足够的成分股价格历史。",
    "Relative rotation graph (weekly 10w / 4w)": "相对轮动图（周频 10周 / 4周）",
    "Relative strength vs the same universe (rebased 100)": "相对同一样本的强弱（基期 100）",
    # tab 02
    "STOCK HEATMAP": "个股热力图", "TRADING PRESSURE": "成交压力", "Heat Map Engine": "热力图引擎", "TradingView Official": "TradingView 官方",
    "Quant Native": "本地量化版", "Heat Map Universe": "热力图范围", "Return Window": "涨跌幅窗口",
    "INDEX LEADERSHIP": "指数龙头", "Nasdaq Core Holdings · Rebased 100": "纳指核心持仓 · 基期 100",
    "CONSTITUENT BREADTH": "成分股宽度", "S&P 500 · % Above Moving Averages by GICS Sector": "标普500 · 各 GICS 板块站上均线的比例",
    "Share of members closing above their 5/20/50/100/200-day SMA. One share class per company; members without a full window are excluded.":
        "收盘价高于 5/20/50/100/200 日均线的成分股占比。每家公司只计一个股票类别；窗口不足的成分股被剔除。",
    "Load 500-stock breadth (downloads two years of prices, about a minute)": "加载 500 只成分股宽度（下载两年价格，约一分钟）",
    "Load constituent analytics (about 600 stocks, three years; roughly a minute the first time)": "加载成分股分析（约 600 只股票、三年数据；首次约一分钟）",
    "Market breadth by sector (% above SMA)": "各板块宽度（站上均线占比 %）",
    "Moving-average slopes — member average of each 200DMA change over N sessions": "均线斜率 — 各成分股 200 日均线在 N 个交易日内变化的平均",
    "Nasdaq-100 P/E source unavailable in this refresh.": "本次刷新未能取得纳指100市盈率数据。", "P/E range": "市盈率区间",
    "INDEX TREND": "指数趋势", "INTERNALS": "内部结构", "SECTOR ATTRIBUTION": "板块归因", "Sector Performance & Contribution": "板块表现与贡献",
    "LONG-TERM REGIME": "长期趋势", "LEADERSHIP TAPE": "领涨榜", "NASDAQ LEADERSHIP": "纳指龙头",
    "ANCHOR COMPARISON": "锚点对比", "SPY / QQQ Anchored Performance": "SPY / QQQ 锚点表现", "RISK APPETITE": "风险偏好",
    "Cross-Asset Market State": "跨资产市场状态", "Loading holdings and constituent prices…": "正在加载持仓与成分股价格…",
    "Downloading constituent history…": "正在下载成分股历史…",
    "No constituent history was returned; breadth is not estimated.": "没有返回成分股历史，不估算宽度。",
    "Sector cumulative price return": "板块累计价格涨幅", "Top 10 holdings": "前十大持仓", "Top 10 holdings — price return": "前十大持仓 — 价格涨幅",
    # tab 03
    "OFFICIAL-WEIGHT MAP": "官方权重图", "S&P 500 Constituents by SPY Weight": "按 SPY 权重排列的标普500成分股",
    "Every member, sized by the fund's published weight and grouped by GICS sector.": "每只成分股，面积为基金公布的权重，按 GICS 板块分组。",
    "ESTIMATED ETF FLOWS": "ETF 估算资金流", "Creation / Redemption Map": "申购 / 赎回图",
    "Estimated net flow from issuer share counts, never from trading volume.": "用发行商的份额数据估算净流入，绝不使用成交量。",
    "Load ETF flow map (about 50 issuer files)": "加载 ETF 资金流图（约 50 个发行商文件）",
    "Loading issuer share histories…": "正在加载发行商份额历史…", "Window": "窗口", "Colour": "颜色", "% of fund assets": "占基金规模 %", "$ millions": "百万美元",
    "Estimated daily net flow — single fund": "单只基金估算日净流入", "ETF": "ETF", "Price": "价格", "Line": "折线", "Candles": "K线", "Period": "周期",
    "Issuer share histories are unavailable right now.": "发行商份额历史暂时无法获取。", "Not enough history for this fund.": "这只基金的历史不足。",
    # tab 04
    "CROSS-ASSET TAPE": "跨资产行情", "MEAN REVERSION RADAR": "均值回归雷达", "COMMODITY FUTURES": "商品期货",
    "Metals, Energy and the Dollar": "金属、能源与美元", "Latest price and returns from free front-month futures quotes.": "来自免费近月期货报价的最新价格与涨跌幅。",
    "Chart": "图表", "Range": "区间", "Futures quotes are unavailable right now.": "期货报价暂时无法获取。",
    "Free Yahoo Finance quotes: front-month futures, not spot prices, so levels differ from a spot feed and returns include contract rolls. Uranium has no free quote and uses the URA miners ETF.":
        "免费的 Yahoo Finance 报价：近月期货而非现货价，所以水平会与现货行情不同，涨跌幅也含合约换月影响。铀没有免费报价，用 URA 矿业 ETF 代替。",
    "Preset": "预设", "CUSTOM": "自定义", "History": "历史", "SMA SLOPES": "均线斜率", "Slope Ticker": "斜率标的", "Chart Range": "图表区间",
    "BETA ATTRIBUTION": "Beta 归因", "Target Ticker": "目标标的",
    # tab 05
    "TECHNICALS": "技术面", "Relative Strength · MA Regime · Z-Score": "相对强弱 · 均线状态 · Z 分数",
    "REGIME SCANNER": "状态扫描", "BOTTOM WATCH": "底部观察", "HOLD / TRIM": "持有 / 减仓", "SINGLE-TICKER TECHNICALS": "单标的技术分析",
    "Signals are research classifications based on relative strength, moving averages and statistical distance. They are not deterministic bottom forecasts or investment advice.":
        "信号是基于相对强弱、均线和统计距离的研究性分类，并非确定的抄底预测，也不构成投资建议。",
    "Ticker": "代码", "PRICE": "价格", "PRICE Z-SCORE": "价格 Z 分数", "200MA SLOPE": "200 日均线斜率", "RATIO": "比值", "Z-SCORE": "Z 分数",
    "TARGET 1D": "标的 1日", "SPY 1D": "SPY 1日", "252D BETA": "252日 Beta", "SPECIFIC RESIDUAL": "特异残差",
    "40-day forward return by Z-score band": "按 Z 分数分档的未来 40 日收益", "Sample": "样本", "Last 2,800 sessions": "最近 2,800 个交易日", "Full history": "全部历史",
    "Configurable technical panel (MA periods, slope window, Bollinger, z-score bars)": "可配置技术面板（均线周期、斜率窗口、布林带、Z 分数柱）",
    "MA periods": "均线周期", "Slope window (d)": "斜率窗口（日）", "Style": "样式", "LOG": "对数",
    "Not enough daily history for this symbol.": "这个代码的日线历史不足。",
    "Prices are split-adjusted without dividend back-adjustment. 200DMA slope = 20-session change, annualised.":
        "价格只做拆股调整，不做分红复权。200 日均线斜率 = 20 个交易日变化，年化。",
    "Z-score vs 200 DMA": "相对 200 日均线的 Z 分数", "SMA slope": "均线斜率",
    "MULTI-TIMEFRAME TECHNICALS": "多周期技术分析", "Multi-Timeframe Indicator Workbench": "多周期指标工作台",
    "Bollinger Bands / anchored VWAP / SSL Hybrid / HA Trend / ADX-DI. Click legend items to hide; double-click to isolate a layer.":
        "布林带 / 锚定 VWAP / SSL Hybrid / HA 趋势 / ADX-DI。点击图例可隐藏，双击可单独查看某一层。",
    "Candlestick timeframe": "K线周期", "Visible bars": "显示根数", "All": "全部", "Indicator Parameters": "指标参数", "Candlestick patterns": "K线形态",
    "Bollinger levels": "布林带位置", "Bollinger": "布林带", "HA Trend": "HA 趋势",
    "No candles are available for this timeframe. Intraday views use only history permitted by the provider and never substitute daily bars.":
        "这个周期没有可用的K线。日内视图只使用数据商允许的历史，绝不用日线代替。",
    "BB length": "布林带周期", "Anchor period": "锚定周期", "VWAP σ multiplier": "VWAP σ 倍数", "Show VWAP bands": "显示 VWAP 通道",
    "Baseline MA": "基准均线", "Baseline length": "基准周期", "SSL2 MA": "SSL2 均线", "SSL2 length": "SSL2 周期", "Exit MA": "离场均线", "Exit length": "离场周期",
    "Channel multiplier": "通道倍数", "ATR length": "ATR 周期", "JMA Phase": "JMA 相位", "JMA Power": "JMA 力度", "Continuation ATR factor": "延续 ATR 系数",
    "Show SSL continuation / exit markers": "显示 SSL 延续 / 离场标记", "SSL layers": "SSL 图层", "Baseline": "基准", "Channel": "通道", "Exit": "离场",
    "HA smoothing MA": "HA 平滑均线", "Trend length": "趋势周期", "Show HA high / low rails": "显示 HA 高低轨", "ADX / DI length": "ADX / DI 周期",
    "Trend threshold": "趋势阈值", "ALMA offset": "ALMA 偏移", "ALMA σ": "ALMA σ",
    # tab 06
    "REGIME & PATTERN DETECTION": "市场状态与形态识别", "Trading Pair": "交易标的", "Analyze": "分析", "CURRENT REGIME": "当前状态",
    "PATTERN SIGNAL": "形态信号", "VS EMA50": "相对 EMA50",
    # options (public build hides the page, kept for completeness)
    "OPTIONS INTELLIGENCE": "期权情报", "Underlying": "标的", "SPOT": "现价", "UOA CONTRACTS": "异常合约数", "±4% OTM IV SKEW": "±4% 虚值 IV 偏斜",
    "CHAIN STATUS": "期权链状态", "VOL > OI SCANNER": "成交量 > 持仓量扫描", "IV SKEW CURVE": "IV 偏斜曲线", "Strike vs Implied Volatility": "行权价 vs 隐含波动率",
    "Call": "看涨", "Put": "看跌", "STRIKE OI PROFILE": "行权价持仓分布", "FULL OPTION CHAIN": "完整期权链",
    # tab 07 / 08
    "PRIMARY MARKET FLOW": "一级市场流量", "LATEST VERIFIED FLOW": "最新已验证流量", "60D MAX INFLOW": "60日最大流入",
    "PRICE · 60D POSITION": "价格 · 60日位置", "DIVERGENCE": "背离",
    "SYSTEMIC RISK LOCKS": "系统性风险锁", "200 SMA TREND LOCK": "200 日均线趋势锁", "CREDIT LIQUIDITY": "信用流动性", "VIX TERM STRUCTURE": "VIX 期限结构",
    "TREND & CREDIT": "趋势与信用", "Index Trend Lock / Credit Ratio": "指数趋势锁 / 信用比率", "VOLATILITY CURVE": "波动率曲线",
    "VIX / VIX3M Term Structure": "VIX / VIX3M 期限结构",
    # tab 09
    "RATES TERMINAL": "利率终端", "U.S. Treasury Par Yield Curve": "美国国债面值收益率曲线", "U.S. Treasury Yield Curve": "美国国债收益率曲线",
    "Official daily par yield curve (1M–30Y) from the U.S. Department of the Treasury; changes in basis points against published dates.":
        "美国财政部官方每日面值收益率曲线（1个月至30年）；变化以基点计，对照已发布日期。",
    "TERM STRUCTURE": "期限结构", "Yield Curve Snapshots": "收益率曲线快照",
    "Latest published curve versus one week, one month and the first published date of the year.": "最新发布的曲线，对比一周前、一个月前和当年首个发布日。",
    "Latest, one week ago, one month ago and start-of-year curve snapshots.": "最新、一周前、一个月前和年初的曲线快照。",
    "RATES HISTORY": "利率历史", "Treasury Yields · 1Y": "国债收益率 · 1年", "Treasury Yields · Level & Change": "国债收益率 · 水平与变化",
    "One-year co-movement of key Treasury maturities (official par yields).": "主要期限国债一年的联动走势（官方面值收益率）。",
    "One-year co-movement and steepening across key Treasury maturities.": "主要期限国债一年的联动与陡峭化。",
    "LEVEL & CHANGE": "水平与变化", "Treasury Yields · Level & Change (bps)": "国债收益率 · 水平与变化（基点）",
    "Green = rising yields, red = falling. 1D = previous published date; 1W/1M = calendar look-back to the nearest earlier published date; YTD = first published date of the year.":
        "绿色 = 收益率上升，红色 = 下降。1D = 上一个发布日；1W/1M = 按日历回看到最近的更早发布日；YTD = 当年首个发布日。",
    "Red indicates falling yields; green indicates rising yields.": "红色表示收益率下降，绿色表示上升。",
    "CURVE SLOPES": "曲线斜率", "2s10s / 3m10s Over Time": "2s10s / 3m10s 走势", "Slope window": "斜率窗口",
    "Slope = longer yield minus shorter yield, in basis points; below zero the curve is inverted.": "斜率 = 长端收益率减短端，单位基点；低于 0 即曲线倒挂。",
    "Negative = inverted curve": "负值 = 曲线倒挂",
    "Official Treasury curve and its bundled snapshot were both unavailable; showing the Yahoo Finance 4-point proxy instead.":
        "官方国债曲线及内置快照均不可用；改为显示 Yahoo Finance 的 4 点代理曲线。",
    "13-week, 5-year, 10-year and 30-year yield indices available through Yahoo Finance; changes are shown in basis points.":
        "通过 Yahoo Finance 取得的 13 周、5 年、10 年和 30 年收益率指数；变化以基点显示。",
    "Treasury yield-index data was unavailable in this refresh.": "本次刷新未能取得国债收益率指数数据。",
    "CREDIT & REAL RATES": "信用与实际利率", "Credit Spreads, Corporate Yields, Real Yields & Breakevens": "信用利差、企业债收益率、实际收益率与盈亏平衡通胀",
    "Daily FRED series (ICE BofA indices for credit). Each series degrades independently.": "FRED 日频数据（信用部分为 ICE BofA 指数）。每个序列独立降级。",
    "Credit window": "信用窗口", "YTD": "年初至今", "MAX": "最长",
    # tab 10
    "LOOK-THROUGH RISK": "穿透风险", "PORTFOLIO ALLOCATION": "组合配置", "GROSS BETA EXPOSURE": "总 Beta 敞口", "TOP LOOK-THROUGH": "最大穿透敞口",
    "CONCENTRATION LOCK": "集中度锁", "CORE HOLDINGS": "核心持仓", "LEVERAGE MAP": "杠杆图", "Nominal vs Effective Exposure": "名义敞口 vs 有效敞口",
    "ETF X-RAY": "ETF 透视", "Holdings, Overlap and Risk vs Benchmark": "持仓、重合度与相对基准的风险",
    "What a fund actually holds and how it has behaved against a benchmark.": "一只基金实际持有什么，以及它相对基准的表现。",
    "Open ETF X-Ray": "打开 ETF 透视", "PORTFOLIO X-RAY": "组合透视", "Your Positions, Looked Through": "穿透你的持仓",
    "Underlying exposure, sector mix and risk against SPY. Nothing is stored or sent anywhere except price requests.":
        "底层敞口、板块分布以及相对 SPY 的风险。除价格请求外，不保存也不发送任何数据。",
    "Open Portfolio X-Ray": "打开组合透视", "Benchmark": "基准", "Largest holdings": "最大持仓",
    "Price history is unavailable for the fund or the benchmark.": "基金或基准的价格历史不可用。", "Not enough overlapping price history.": "重叠的价格历史不足。",
    "GICS sector mix": "GICS 板块分布", "Positions": "持仓", "Amounts are": "数值含义", "Weights": "权重", "Shares": "股数", "Dollar values": "美元金额",
    "Look through ETFs into their holdings": "穿透 ETF 看底层持仓", "One position per line: ticker and amount (for example “XLK 40”). Choose what the amounts mean.":
        "每行一个持仓：代码和数值（例如“XLK 40”）。请选择数值的含义。",
    "Enter at least one position.": "请至少输入一个持仓。", "Only the first 40 positions are analysed.": "只分析前 40 个持仓。",
    "Allocation": "配置", "Largest underlying exposures": "最大底层敞口", "GICS sector exposure": "GICS 板块敞口",
    "Stocks outside the S&P 500, bonds, commodities and unlisted fund remainders fall under “Other”.": "标普500以外的股票、债券、商品和基金未列出的余额归入“其他”。",
    "Backtest of today's weights vs SPY": "按当前权重回测，对比 SPY",
    "Holds these weights constant (rebalanced daily), no costs or taxes. It starts when every position has a price, so a recent listing shortens it. It is not your realised performance.":
        "假设一直保持这些权重（每日再平衡），不含成本和税费。从所有持仓都有价格的那天开始，所以新上市的标的会缩短回测。这不是你的真实业绩。",
    "Not enough common history.": "共同历史不足。", "Risk contribution": "风险贡献", "Daily-return correlation": "日收益相关性",
    # tab 11 / 12
    "MACRO SNAPSHOT": "宏观快照", "Latest Prints · Change vs Prior": "最新公布值 · 较前值变化",
    "FRED series; each card shows the latest published value, its observation month and the change from the previous print.":
        "FRED 数据；每张卡片显示最新公布值、对应月份以及较前一次的变化。",
    "GROWTH / INFLATION MAP": "增长 / 通胀象限", "Last 12 Months' Path": "近 12 个月轨迹", "Where activity and inflation momentum sit, month by month.": "逐月显示经济活动与通胀动能所处的位置。",
    "Regime map unavailable: required FRED series missing.": "象限图不可用：缺少所需的 FRED 数据。",
    "This quadrant rule is this dashboard's own, chosen to be transparent; it is not the reference site's unpublished method.":
        "这个象限规则是本看板自定的，力求透明；并非参考站未公开的方法。",
    "UPCOMING RELEASES": "即将公布的数据", "Next Major U.S. Data Prints": "未来重要的美国经济数据",
    "Payrolls, CPI, retail sales, GDP and PCE from the FRED release calendar. Times are US Eastern.": "非农、CPI、零售、GDP 和 PCE，来自 FRED 发布日历；时间为美东时间。",
    "FRED has not listed further dates for these releases yet.": "FRED 尚未列出这些数据之后的日期。", "Next year's dates appear once FRED publishes them.": "明年的日期要等 FRED 公布后才会出现。",
    "FED POLICY PATH": "美联储政策路径", "Market-Implied Rate Path": "市场隐含利率路径", "Loading Atlanta Fed probability tracker…": "正在加载亚特兰大联储概率追踪器…",
    "Atlanta Fed Market Probability Tracker (CME 3-month SOFR options). Cut / hike = probability that average SOFR in the window is below / above the current target range; hold = the remainder.":
        "亚特兰大联储市场概率追踪器（CME 3 个月 SOFR 期权）。降息 / 加息 = 窗口内平均 SOFR 低于 / 高于当前目标区间的概率；按兵不动 = 其余概率。",
    "MACRO FINANCIAL CONDITIONS": "宏观金融状况", "Macro Deep Dive · FRED Financial Stress & Inflation": "宏观深度 · FRED 金融压力与通胀",
    "Direct FRED / OFR public CSV access without an API key, with a dated bundled snapshot as fallback.": "直接读取 FRED / OFR 公开 CSV，无需 API Key，并带有标注日期的内置快照作为备用。",
    "INFLATION TAPE": "通胀数据", "Inflation · Last 12 Monthly Releases": "通胀 · 最近 12 次月度公布",
    "FINANCIAL CONDITIONS": "金融状况", "SYSTEMIC STRESS": "系统性压力",
    "EVENT PULSE": "事件脉搏", "COMPOSITE REGIME": "综合状态", "SIGNAL SCORE": "信号得分", "SPY BREADTH": "SPY 宽度", "DATA IMPACT": "数据影响", "BREAKING TAPE": "快讯",
    "Automated interpretation uses market proxies rather than a natural-language sentiment model. Read the source and verify publication time for breaking news.":
        "自动解读使用市场代理指标，而不是自然语言情绪模型。快讯请阅读原文并核实发布时间。",
    # tab 13
    "COMPANY RESEARCH": "个股研究", "Fundamentals from SEC Filings": "基于 SEC 申报的基本面",
    "Valuation, peers, statements, dividends, filings and build-your-own DCF / sum-of-the-parts.": "估值、同行、财报、分红、公告，以及可自行搭建的 DCF / 分部估值。",
    "Load company research": "加载个股研究", "CIK (only if not S&P 500)": "CIK（仅非标普500需填）", "View": "视图",
    "Valuation & Quality": "估值与质量", "Relative Value": "相对估值", "Financials": "财务报表", "Dividends": "分红", "SEC Filings": "SEC 公告", "DCF": "DCF", "SOTP": "分部估值",
    "Valuation multiples (trailing)": "估值倍数（滚动）", "Profitability & quality (TTM, arrows vs one year earlier)": "盈利与质量（TTM，箭头为较一年前）",
    "ROE = TTM net income ÷ average equity. ROIC = NOPAT ÷ (debt + equity − cash and short-term investments). Rule of 40 = revenue growth + FCF margin. Cash conversion = FCF ÷ net income.":
        "ROE = TTM 净利润 ÷ 平均股东权益。ROIC = NOPAT ÷（债务 + 权益 − 现金及短期投资）。40 法则 = 收入增速 + 自由现金流率。现金转化率 = 自由现金流 ÷ 净利润。",
    "Peer group": "同行范围", "GICS industry": "GICS 行业", "GICS sector": "GICS 板块", "Income statement": "利润表", "Margins & growth": "利润率与增长",
    "Balance sheet": "资产负债表", "Cash flow": "现金流量表", "Statement frequency": "报表频率", "Trend frequency": "趋势频率", "Annual": "年度", "Quarterly": "季度",
    "Dividends and splits from Yahoo Finance; buybacks, dividends paid and share count from SEC filings.": "分红和拆股来自 Yahoo Finance；回购、已付股息和股本来自 SEC 申报。",
    "Dividend history (per share, by calendar year; current year partial)": "分红历史（每股，按自然年；当年为部分）", "Stock splits": "拆股记录",
    "Show": "显示", "No cash dividends on record.": "没有现金分红记录。", "No splits on record.": "没有拆股记录。",
    "No matching filings in the recent submissions feed.": "近期申报列表里没有匹配的公告。", "Not enough annual history for this company.": "这家公司的年度历史不足。",
    "A teaching model, not a target price or advice. Historical figures come from SEC filings; every assumption is yours.": "这是教学用模型，不是目标价也不是建议。历史数据来自 SEC 申报，所有假设由你自己填写。",
    "Historical (SEC)": "历史数据（SEC）", "— NWC here = receivables + inventory − payables": "— 这里的净营运资本 = 应收账款 + 存货 − 应付账款",
    "Mid-year convention": "年中折现", "Forecast drivers — fill every cell to see the implied price": "预测假设 — 填满所有格子即可看到隐含股价",
    "Sensitivity — implied price (WACC × exit multiple)": "敏感性 — 隐含股价（WACC × 退出倍数）",
    "Complete the forecast drivers to see the valuation and sensitivity table.": "请填完预测假设，以查看估值和敏感性表。",
    "A teaching template, not a target price. Value = metric × multiple × ownership %. EV-method segments run through the net-debt bridge; equity-method segments (P/E, stakes) are added after it. For Direct methods, Bear/Base/Bull are values in $ millions.":
        "这是教学用模板，不是目标价。价值 = 指标 × 倍数 × 持股比例。企业价值法的分部要经过净债务桥；权益法分部（市盈率、股权）在其后加入。直接法的悲观/基准/乐观是以百万美元计的金额。",
    "Diluted shares (M)": "摊薄股本（百万）", "Net debt ($M)": "净债务（百万美元）",
    "Enter at least one segment (metric and multiple, or a direct value) to see the valuation.": "请至少填一个分部（指标和倍数，或直接金额）以查看估值。",
    "Peer comparison is built from S&P 500 members; this ticker is not in the classification file.": "同行对比基于标普500成分股；这个代码不在分类文件里。",
    "No peer filings could be loaded.": "无法加载同行的申报数据。",
    "No SEC CIK for this ticker. It is filled automatically for S&P 500 members; enter the CIK, or set SEC_USER_AGENT (a name and contact address, as SEC's fair-access policy asks) to look up any ticker.":
        "这个代码没有 SEC CIK。标普500成分股会自动填入；请手动输入 CIK，或设置 SEC_USER_AGENT（姓名加联系邮箱，SEC 公平访问政策的要求）以查询任意代码。",
    "No US-GAAP revenue facts or no market price for this ticker (foreign filers using IFRS are not covered).": "这个代码没有美国会计准则的收入数据或没有市场价格（采用 IFRS 的外国发行人不在覆盖范围内）。",
    # tab 14
    "PORTFOLIO REBALANCER": "组合再平衡", "Drift, Trades and Rule Backtests": "偏离、交易单与规则回测", "Enter holdings, targets and tolerance bands.": "输入持仓、目标权重和容忍区间。",
    "Open rebalancer": "打开再平衡工具",
    "Holdings stay in this browser session only; nothing is saved to disk or sent anywhere. Only the ticker symbols are used to request prices.":
        "持仓只保留在当前浏览器会话里，不会保存到磁盘，也不会发送到任何地方；只用代码去请求价格。",
    "Reset to example": "恢复示例", "Cash $": "现金 $", "New cash $": "新增现金 $", "Rule": "规则", "Band (trade out-of-band)": "区间法（只交易越界的）",
    "Calendar (trade all)": "定期法（全部交易）", "Rebalance to": "调整到", "Target": "目标", "Band edge": "区间边缘",
    "Current vs target weight": "当前与目标权重", "New-cash deployment — shortfall-weighted, no selling": "新增现金投放 — 按缺口加权，不卖出",
    "3 years": "3 年", "5 years": "5 年", "10 years": "10 年", "Start capital $": "起始资金 $", "Cost bps / trade": "每笔成本（基点）",
    "Results by rule": "各规则结果", "No price history for these tickers.": "这些代码没有价格历史。", "Enter New cash $ to see a deployment plan.": "输入新增现金即可看到投放方案。",
    "Not enough overlapping history for a backtest.": "重叠的历史不足，无法回测。", "Correlation of daily returns": "日收益相关性", "Annualised volatility by rule": "各规则的年化波动率",
    # misc
    "GO": "执行", "Language": "语言", "Access key": "访问密钥", "Level": "层级", "Candles": "K线", "Reset": "重置",
}


# Header, status badges and card text that the app builds as HTML. Exact text first, then the patterns below.
EXTRA.update({
    "BUY-SIDE QUANT PORTAL": "买方量化门户", "CROSS-ASSET INTELLIGENCE": "跨资产情报", "ROTATION": "板块轮动", "PRIMARY FLOW": "一级市场流量",
    "SYSTEM RISK": "系统性风险", "PRE-MARKET": "盘前", "MARKET OPEN": "开盘中", "MARKET CLOSED": "已收盘", "AFTER-HOURS": "盘后", "HOLIDAY": "休市",
    "EARLY CLOSE": "提前收盘", "LAST UPDATED": "最后更新", "GLOBAL MARKET PULSE": "全球行情脉搏", "60S FRAGMENT": "60 秒局部刷新",
    "45S QUOTE CACHE": "45 秒行情缓存", "SPX DRAWDOWN": "标普500 回撤", "NDX DRAWDOWN": "纳指100 回撤", "SPX DR…": "标普500 回撤", "NDX DR…": "纳指100 回撤",
    "OFFICIAL FLOW WATCH": "官方流量观察", "MIXED / MONITOR": "分化 / 观察", "RISK CIRCUIT BREAKER": "风险熔断",
    "AI momentum:": "AI 动能：", "System risk:": "系统风险：", "Execution discipline:": "执行纪律：", "tightening": "收紧", "easing": "放松",
    "contango / normal": "期货升水 / 正常", "backwardation": "期货贴水", "DATA FRESHNESS": "数据新鲜度", "source, latest observation and sessions behind": "来源、最新观测与落后交易日数",
    "PRIMARY-MARKET FLOW": "一级市场流量", "MARKET INTERNALS": "市场内部结构", "RRG IMPROVING": "RRG 改善", "MACRO FIREWALL": "宏观防火墙",
    "Leading": "领先", "Weakening": "转弱", "Lagging": "落后", "Improving": "改善", "OK": "正常", "RISK": "风险", "ACTIVE": "活跃", "UNREAD": "未读", "HISTORY": "历史",
    "SUM": "合计", "MISSING": "缺失", "TRADING DAYS": "个交易日", "HIGH": "高点", "QUOTE": "报价",
})

# (regex, replacement) for whole strings that embed live values.
PATTERNS = [
    (r"STRATEGIC RISK LOCK: (.*) below the 200-day SMA\. Leveraged-long allocation is disabled\.", r"战略风险锁：\1 低于 200 日均线，已禁用杠杆做多配置。"),
    (r"Awaiting issuer shares: (.*)", r"等待发行商份额：\1"),
    (r"(\d+) recent RRG upgrades · Risk lock active", r"近期 \1 个 RRG 升级 · 风险锁已启用"),
    (r"(\d+) recent RRG upgrades", r"近期 \1 个 RRG 升级"),
    (r"(Leading|Weakening|Lagging|Improving) → (Leading|Weakening|Lagging|Improving) over the last (\d+) sessions", r"\1 → \2，近 \3 个交易日"),
    (r"200SMA (\d+) · Credit (\w+) · VIX (\w+)", r"200日均线 \1 · 信用 \2 · VIX \3"),
    (r"ACTIVE (\d+) · UNREAD (\d+) · HISTORY (\d+)", r"活跃 \1 · 未读 \2 · 历史 \3"),
    (r"(\d+) TRADING DAYS · HIGH (\S+)", r"\1 个交易日 · 高点 \2"),
    (r"(\d+) MISSING", r"缺失 \1"),
    (r"DATA (\S+) · SOURCE (.*?) · LIVE PULSE CACHE (\S+) · RESEARCH CACHE (\S+) · STATIC SECTOR / CONSTITUENT WEIGHTS ARE VISUAL PROXIES · FOR RESEARCH ONLY, NOT INVESTMENT ADVICE",
     r"数据 \1 · 来源 \2 · 行情缓存 \3 · 研究缓存 \4 · 静态板块 / 成分权重仅为视觉代理 · 仅供研究，不构成投资建议"),
    (r"(\d{4}-\d\d-\d\d \d\d:\d\d) ET · until open (.*)", r"\1 美东 · 距开盘 \2"),
    (r"(\d{4}-\d\d-\d\d \d\d:\d\d) ET · until close (.*)", r"\1 美东 · 距收盘 \2"),
    (r"QUOTE (\S+) ET", r"报价 \1 美东"),
]

EXTRA.update({
    "REAL GDP": "实际 GDP", "GDPNOW": "GDPNow 预测", "UNEMPLOYMENT": "失业率", "NONFARM PAYROLLS": "非农就业", "CORE PCE YOY": "核心 PCE 同比",
    "CHICAGO FED NAI": "芝加哥联储活动指数", "FED FUNDS (UPPER)": "联邦基金利率（上限）", "Growth & Activity": "增长与活动", "last 12 months": "近 12 个月",
    "Labor Market": "劳动力市场", "Inflation — PCE & CPI": "通胀 — PCE 与 CPI",
    "Blank = not published. Quarterly prints repeat across their quarter.": "空白 = 尚未公布。季度数据在整个季度内重复显示。",
    "Stagflation": "滞胀", "Overheating": "过热", "Goldilocks": "温和增长", "Slowdown / disinflation": "放缓 / 通胀回落",
    "CONTROLLED": "可控", "LOCKED": "已锁定", "LOW ZONE": "低位区", "NO CONFIRMATION": "无确认", "Broken": "跌破", "Current": "当前",
    "NFCI": "NFCI（芝加哥联储金融状况）", "OFR Financial Stress Index": "OFR 金融压力指数",
})
PATTERNS += [
    (r"Observation date (\S+) · current target range (.*)", r"观测日 \1 · 当前目标区间 \2"),
    (r"(NFCI|OFR Financial Stress Index) · Current (\S+)", r"\1 · 当前 \2"),
]

EXTRA.update({
    "Risk-free (10y UST) %": "无风险利率（10年美债）%", "Beta (1y daily vs SPY)": "Beta（近1年日频，对 SPY）", "Equity risk premium %": "股权风险溢价 %",
    "Cost of debt %": "债务成本 %", "Tax rate %": "税率 %", "Exit multiple EV/EBITDA": "退出倍数 EV/EBITDA", "Terminal growth % (cross-check)": "永续增长率 %（交叉验证）",
})
PATTERNS += [
    (r"SEC EDGAR filings through (\S+)\. Trailing and reported figures only — no estimates\.", r"SEC EDGAR 申报数据截至 \1。仅含滚动和已披露数据，没有预测。"),
    (r"WACC = (\S+) · cost of equity (\S+) · equity (\S+) / debt (\S+)", r"WACC = \1 · 股权成本 \2 · 股权 \3 / 债务 \4"),
]
