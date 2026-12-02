from macro.jin10_fed_forecast import _norm_date_label, _parse_rows


def test_norm_date():
    assert _norm_date_label("2026.12.9") == "2026-12-09"
    assert _norm_date_label("2027.01.27") == "2027-01-27"


def test_parse_rows_nearest():
    rows = [
        ["预测利率", "2026.12.9", "2027.01.27"],
        ["3.75%-4.00%(当前利率)", "0.0%", "0.0%"],
        ["4.00%-4.25%", "88.9%", "27.7%"],
        ["4.25%-4.50%", "11.1%", "64.7%"],
        ["4.50%-4.75%", "", "7.7%"],
    ]
    meetings = _parse_rows(rows)
    assert len(meetings) == 2
    nearest = meetings[0]
    assert nearest["date_label"] == "2026.12.9"
    assert nearest["date"] == "2026-12-09"
    by_label = {b["label"]: b["probability"] for b in nearest["buckets"]}
    assert by_label["4.00%-4.25%"] == 88.9
    assert by_label["4.25%-4.50%"] == 11.1
    # 空单元格不计入
    assert "4.50%-4.75%" not in by_label or by_label.get("4.50%-4.75%") is None
