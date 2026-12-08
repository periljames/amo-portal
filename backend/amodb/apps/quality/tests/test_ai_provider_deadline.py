from amodb.apps.ai.providers import openai


def test_slow_generation_gets_full_deadline(monkeypatch):
    calls = []
    def request(_url, **kwargs):
        calls.append(kwargs["timeout"])
        return 200, {"id": "draft"}, 18000
    monkeypatch.setattr(openai, "json_request", request)
    monkeypatch.setattr(openai.time, "perf_counter", lambda: 0)
    provider = openai.OpenAIProvider(api_key="test", api_base_url="https://api.openai.com", timeout_seconds=60)
    payload, _ = provider._post("/v1/responses", {})
    assert payload["id"] == "draft"
    assert calls == [60]


def test_retry_uses_remaining_deadline(monkeypatch):
    calls = []
    clock = iter([0, 0, 20, 20, 22])
    monkeypatch.setattr(openai.time, "perf_counter", lambda: next(clock))
    monkeypatch.setattr(openai.time, "sleep", lambda _: None)
    def request(_url, **kwargs):
        calls.append(kwargs["timeout"])
        return (503, {}, 0) if len(calls) == 1 else (200, {"id": "draft"}, 0)
    monkeypatch.setattr(openai, "json_request", request)
    provider = openai.OpenAIProvider(api_key="test", api_base_url="https://api.openai.com", timeout_seconds=60)
    provider._post("/v1/responses", {})
    assert calls == [60, 40]
