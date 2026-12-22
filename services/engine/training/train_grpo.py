"""Pillar 4 — Ready-to-run GRPO (RLVR) Training Entrypoint for Qwen3-8B / Gemma-3-12B.

Uses SpanGate + Z3 BoundaryProbes (`training.reward.score_candidate_ir`) as the
automated reward function. Requires CUDA GPU + `pip install -e .[ml]` and
downloaded model weights; never produces fabricated training curves.
"""

from __future__ import annotations

import argparse

from .dataset_builder import build_seed_dataset
from .reward import score_candidate_ir


def main() -> None:
    parser = argparse.ArgumentParser(description="RLVR/GRPO trainer for Contract-to-Z3 compiler")
    parser.add_argument("--model", default="Qwen/Qwen3-8B", help="Base open-weight model ID")
    parser.add_argument("--output-dir", default="training/outputs/contract-z3-grpo")
    parser.add_argument("--dry-run", action="store_true", help="Validate dataset & reward loop only")
    args = parser.parse_args()

    dataset = build_seed_dataset()
    if args.dry_run:
        print(f"Dry-run OK: {len(dataset)} seed RLVR example(s), reward verifier wired.")
        return

    try:
        import torch
        from datasets import Dataset
        from peft import LoraConfig
        from trl import GRPOConfig, GRPOTrainer
    except ImportError as exc:
        raise RuntimeError(
            "GRPO training requires CUDA PyTorch + TRL + PEFT + datasets "
            "(install with: pip install torch transformers trl peft datasets)."
        ) from exc

    if not torch.cuda.is_available():
        raise RuntimeError("No CUDA GPU detected. Run with --dry-run on CPU or use a GPU box.")

    by_prompt = {ex.prompt: ex for ex in dataset}
    hf_ds = Dataset.from_list([{"prompt": ex.prompt} for ex in dataset])

    def reward_fn(prompts: list[str], completions: list[str], **_: object) -> list[float]:
        scores: list[float] = []
        for p, comp in zip(prompts, completions):
            ex = by_prompt[p]
            scores.append(score_candidate_ir(comp, ex).r_total)
        return scores

    peft_cfg = LoraConfig(r=16, lora_alpha=32, target_modules=["q_proj", "v_proj"], task_type="CAUSAL_LM")
    train_cfg = GRPOConfig(
        output_dir=args.output_dir,
        per_device_train_batch_size=1,
        num_generations=4,
        learning_rate=5e-6,
        max_steps=50,
        bf16=True,
    )
    trainer = GRPOTrainer(
        model=args.model,
        reward_funcs=reward_fn,
        args=train_cfg,
        train_dataset=hf_ds,
        peft_config=peft_cfg,
    )
    trainer.train()
    trainer.save_model(args.output_dir)


if __name__ == "__main__":
    main()
