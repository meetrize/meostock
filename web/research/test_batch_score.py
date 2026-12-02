from research.batch_score import batch_score, score_one


def test_batch_score_empty():
    out = batch_score([], limit=5)
    assert out["ok"] is True
    assert out["results"] == []


def test_score_one_shape():
    # 不依赖真实行情是否齐全：至少返回结构
    row = score_one("600036.SH")
    assert "symbol" in row
    assert "ok" in row
