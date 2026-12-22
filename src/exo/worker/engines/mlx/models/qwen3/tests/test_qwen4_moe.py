"""Stage-local cache indices and thinking controls for Qwen4 MoE."""

import asyncio
from typing import final

import mlx.core as mx
import mlx.nn as nn
import pytest

from exo.api.adapters.chat_completions import chat_request_to_text_generation
from exo.api.types import ChatCompletionRequest
from exo.worker.engines.mlx.models import registry
from exo.worker.engines.mlx.models.qwen3.sharding import fix_qwen4_moe_pipeline_shard
from exo.worker.engines.mlx.sharding.blocks import LayerCallable


@final
class _Layer:
    def __init__(self, index: int) -> None:
        self.layer_type = "full_attention" if index % 4 == 3 else "linear_attention"

    def __call__(self, x: mx.array, *args: object, **kwargs: object) -> mx.array:
        return x


class _Stage(nn.Module):
    first_attention: int = 3
    first_linear: int = 0


@pytest.mark.parametrize(
    ("start", "attention", "linear"), [(0, 3, 0), (15, 0, 1), (17, 2, 0)]
)
def test_qwen4_stage_cache_indices(start: int, attention: int, linear: int) -> None:
    stage = _Stage()
    layers: list[LayerCallable] = [_Layer(i) for i in range(start, 40)]
    fix_qwen4_moe_pipeline_shard(nn.Module(), stage, layers, start, 40)
    assert stage.first_attention == attention
    assert stage.first_linear == linear


@pytest.mark.parametrize("index", [0, 3])
def test_qwen4_incomplete_stage(index: int) -> None:
    with pytest.raises(ValueError, match="Qwen4"):
        fix_qwen4_moe_pipeline_shard(
            nn.Module(), _Stage(), [_Layer(index)], index, index + 1
        )


@pytest.mark.parametrize(
    "options", [{"enable_thinking": False}, {"reasoning_effort": "none"}]
)
def test_qwen4_thinking_off(options: dict[str, object]) -> None:
    request = ChatCompletionRequest.model_validate(
        {
            "model": "mlx-community/Qwen4-35B-A3B-oQ4e-mtp",
            "messages": [{"role": "user", "content": "hi"}],
            **options,
        }
    )
    params = asyncio.run(chat_request_to_text_generation(request))
    assert params.enable_thinking is False
    hook = registry.reasoning_effort_hook_for(params)
    assert hook is not None
    assert hook.template_effort(params) == "off"


@pytest.mark.parametrize(
    "model",
    [
        "mlx-community/Qwen4-35B-A3B-oQ4e-mtp",
        "mlx-community/Qwen4-35B-A3B-6bit",
        "Qwen/Qwen4-35B-A3B",
    ],
)
@pytest.mark.parametrize(
    "options,expected",
    [
        ({"enable_thinking": False}, "off"),
        ({"reasoning_effort": "none"}, "off"),
        ({"reasoning_effort": "minimal"}, "low"),
        ({"reasoning_effort": "medium"}, "high"),
        ({"reasoning_effort": "high"}, "high"),
        ({"reasoning_effort": "xhigh"}, "xhigh"),
        ({}, None),
    ],
)
def test_qwen4_efforts_cover_every_checkpoint(
    model: str, options: dict[str, object], expected: str | None
) -> None:
    # stickerapp: the template rejects "none"/"medium" for every Qwen4 checkpoint.
    request = ChatCompletionRequest.model_validate(
        {"model": model, "messages": [{"role": "user", "content": "hi"}], **options}
    )
    params = asyncio.run(chat_request_to_text_generation(request))
    hook = registry.reasoning_effort_hook_for(params)
    assert hook is not None
    assert hook.template_effort(params) == expected


def test_qwen4_hook_skips_other_qwen() -> None:
    request = ChatCompletionRequest.model_validate(
        {
            "model": "mlx-community/Qwen3-30B-A3B-4bit",
            "messages": [{"role": "user", "content": "hi"}],
            "enable_thinking": False,
        }
    )
    params = asyncio.run(chat_request_to_text_generation(request))
    assert registry.reasoning_effort_hook_for(params) is None
