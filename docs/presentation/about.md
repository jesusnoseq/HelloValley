# Hello Valley

## Inspiration

My favorite part of *Stardew Valley* and *Animal Crossing* is getting to know the neighbors. I wanted to build a simpler village where saying hello is a chance to practice a new language.

## What it does

Hello Valley brings players together in a small browser-based town. You can practice with another player or ask a village shopkeeper what something costs in the language you're learning.

## How I built it

I rendered the village with Three.js and React Three Fiber and used Colyseus to keep players in sync. Firebase AI Logic powers villager dialogue, Firestore saves player progress, and LiteRT supports on-device speech synthesis.

## Challenges I ran into

Timing was the hardest part. When a villager takes too long to answer a simple hello, even a good reply can feel awkward.

## What I'm proud of

I'm proudest of the visual style. The isometric view makes the village feel like a miniature diorama you can actually walk around in.

## What I learned

The local language models I tried weren't fast enough to keep a conversation flowing. I'd like to try them again as they improve.

## What's next for Hello Valley

I had fun building Hello Valley. I might return to it if players want a regular place to meet and practice together.
