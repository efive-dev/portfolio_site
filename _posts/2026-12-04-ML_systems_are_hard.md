---
title: "Frankly, ML systems are hard!"
date: 2026-12-04
description: "Challenges of doing something new and how I face uncertainties in software engineering."
tags: [ML, Systems]
---

As part of my new job at *Verizon Connect* I have been tackling many new challenges, from learning 
how to coordinate with many different people to fine tune algorithms for computer vision applications.

---

My position involves *architecting*, *designing* and *implementing* **ML Systems** for dashcams 
and video platforms. The role sits at the intersection of lower level engineering as the 
hardware is constrained and higher level general AI problems.
I've had quite a difficult time adapting my *mindset* to this heterogeneous set of problems. I thrive 
on deterministic clarity and *ML* feels a lot like guesswork. Embedded systems best practices involve 
tools that are deterministic by design: *finite state machines* and *stack traces* are two such examples. 
ML systems often rely on foggy and obfuscated concepts and have to deal with a multitude of edge cases, 
that often are related to conditions completely outside your control (e.g, for dashcams: the weather or visibility of speed signs).

---

For a while, that felt like losing my footing. Eventually (thanks to my wonderful peers), I realized facing uncertainty isn't about abandoning rigor, it's about shifting where you put it:

- **Hard budgets over soft guesses:** Accuracy is probabilistic, but hardware isn't. Anchoring fuzzy models inside a strict per frame **latency budget** gave me back the concrete boundaries I was missing.
- **Data as tests:** When rain and glare break the system, curating edge case evaluation sets becomes the new unit testing.
- **Constraints as a shared language:** Translating model accuracy into millisecond and memory costs aligns firmware and ML engineers around concrete trade offs.

I still miss the clean predictability of a stack trace. But building reliable systems on top of uncertain components isn't a bug in the job it *is* the job.

---

If you read to this point you are a legend!

Stay tuned, hungry and most of all stay systems!
