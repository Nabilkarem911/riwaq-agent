"""Demo: one agent's learning becomes the other's advantage.

Runs in labelled local simulation with no key; set MEKO_API_KEY (and
optionally MEKO_DATAPACK_ID) to run the same flow against Meko Cloud.
"""
from meko_memory import SharedMemory, from_env


def main() -> None:
    sm: SharedMemory = from_env()
    print(f"mode: {sm.mode}")

    # 1. Riwaq learns a lesson the hard way (private).
    lesson = sm.learn(
        "riwaq",
        "Before drafting any grant application, verify the official source, "
        "the deadline, and eligibility. Aggregator pages are not evidence.",
        kind="lesson", source="pulse-41")
    lesson_id = lesson.id if hasattr(lesson, "id") else lesson.get("id")
    print(f"riwaq learned (private): {lesson_id}")

    # 2. Wanas cannot see Riwaq's private memory.
    before = sm.recall("wanas", "verify grant deadline eligibility")
    seen_before = any("Aggregator" in m["text"] for m in before["memory"])
    print(f"wanas sees riwaq private memory before sharing: {seen_before}")

    # 3. Owner-approved promotion to shared knowledge (one-way in Meko).
    sm.share("riwaq", [lesson_id])
    print("promoted to shared knowledge")

    # 4. Now Wanas recalls it, with provenance.
    after = sm.recall("wanas", "verify grant deadline eligibility")
    for m in after["memory"]:
        print(f"wanas recalled [{m['visibility']}] from {m['agent_id']} "
              f"score={m['score']:.2f}: {m['text'][:80]}...")

    # 5. Wanas keeps her own private mind.
    sm.learn("wanas", "Measure first: a small tested step beats a long plan.",
             kind="preference")
    riwaq_view = sm.recall("riwaq", "measure small tested step")
    leaked = any("Measure first" in m["text"] for m in riwaq_view["memory"])
    print(f"riwaq sees wanas private memory: {leaked}")

    # 6. Decision trace.
    if hasattr(sm.backend, "traces"):
        print("decision trace:")
        for t in sm.backend.traces():
            print(f"  {t.actor} {t.action} {t.detail[:60]}")


if __name__ == "__main__":
    main()
