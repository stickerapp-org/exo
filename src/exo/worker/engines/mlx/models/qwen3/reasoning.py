"""reasoning_effort for Qwen4 MoE and the Qwen3.8 chat template (Qwen3.8-27B and Qwen3.8-Flash-Next share
it byte for byte).

With thinking on, the Qwen3.8 template accepts only "xhigh" (its default, which also adds an
instruction to think carefully), "medium" and "low" (which adds an instruction to keep
thinking brief), and raises on any other value, so "minimal" and "high" made requests fail.
With thinking off it ignores the effort.

The Qwen4 template accepts "xhigh", "high", "low" and "off", and raises on anything else,
including the "none" the API normalizes disabled thinking to. That holds for every Qwen4
checkpoint (BF16, OMLX, community quants), so match on the model id, not one repo.
"""

from exo.shared.types.text_generation import ReasoningEffort, TextGenerationTaskParams
from exo.worker.engines.mlx.models.family import ReasoningEffortHook

_TEMPLATE_EFFORT: dict[ReasoningEffort, str] = {
    "minimal": "low",
    "low": "low",
    "medium": "medium",
    "high": "xhigh",
    "xhigh": "xhigh",
}

_QWEN4_TEMPLATE_EFFORT: dict[ReasoningEffort, str] = {
    "minimal": "low",
    "low": "low",
    "medium": "high",
    "high": "high",
    "xhigh": "xhigh",
}


def _is_qwen4(task_params: TextGenerationTaskParams) -> bool:
    model = task_params.model.lower()
    return "qwen4-" in model or "qwen-4-" in model


def applies_to(task_params: TextGenerationTaskParams) -> bool:
    model = task_params.model.lower()
    return "qwen3.8" in model or "qwen-3.8" in model or _is_qwen4(task_params)


def template_effort(task_params: TextGenerationTaskParams) -> str | None:
    """Map Exo effort levels to the values accepted by the template."""
    effort = task_params.reasoning_effort
    if _is_qwen4(task_params):
        # Qwen4 rejects the API's normalized "none" even with enable_thinking=False.
        if task_params.enable_thinking is False or effort == "none":
            return "off"
        if effort is None:
            return None
        return _QWEN4_TEMPLATE_EFFORT.get(effort)
    if effort is None or task_params.enable_thinking is False:
        return None
    return _TEMPLATE_EFFORT.get(effort)


def thinking_off_suffix(_task_params: TextGenerationTaskParams) -> str | None:
    # The template turns thinking off itself (enable_thinking=false)
    return None


HOOK = ReasoningEffortHook(
    applies_to=applies_to,
    template_effort=template_effort,
    thinking_off_suffix=thinking_off_suffix,
)
