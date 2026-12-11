---
title: Zero-Copy Didn't Make Moqtopus Faster
date: 2026-12-11
category: Computer
description: How I cut memory copying by 74% and nearly doubled peak RSS
ogp: moqtopus-zerocopy-en
---

My [last blog post](/en/posts/moqt-experiment-en/) (two years ago) was about MoQ, and so is this one.

### tl;dr
With MsQuic's app-owned buffers, [Moqtopus](https://github.com/yatagai-mm/Moqtopus) copied **74% less data** on the subscriber side.

But it didn't get any faster. It also used more memory.

## Point-cloud video and Moqtopus

I've been working on streaming point-cloud video of baseball games over MoQ. Even at mediocre quality, my dataset takes over 700 Mbps. For this test I streamed 16 parts of the field, one MoQ object per part per frame. That's 960 objects a second at 60 fps, and a single one can easily be 140 KB.

[Moqtopus](https://github.com/yatagai-mm/Moqtopus) is a MoQ client I built on top of MsQuic. I've been developing and optimizing it specifically for streaming point-cloud video.

![Moqtopus](/media/moqtopus.png)
(Cute-ass Moqtopus)

## Where's the copy?

In subgroup mode, the publisher writes a subgroup header and a bunch of objects to a QUIC stream. On the subscriber side MsQuic hands those bytes to Moqtopus in chunks, with no idea where one object ends and the next one starts.

When the peer opens a stream, Moqtopus installs a temporary handler called `PeerStreamGate` to read the stream type (Fig 1).

<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,420px),1fr));gap:24px;width:min(96vw,1240px);position:relative;left:50%;transform:translateX(-50%);margin:16px 0;text-align:center">
  <figure style="margin:0">
    <figcaption><strong>Fig 1. When the stream opens</strong></figcaption>
    <a href="/media/moqtopus-stream-setup.svg"><img style="display:block;width:100%;margin-top:8px" src="/media/moqtopus-stream-setup.svg" alt="MsQuic notifies the transport adapter, which creates a StreamContext. The subscriber installs PeerStreamGate as its first sink."></a>
  </figure>
  <figure style="margin:0">
    <figcaption><strong>Fig 2. Once the subgroup is identified</strong></figcaption>
    <a href="/media/moqtopus-subgroup-receive.svg"><img style="display:block;width:100%;margin-top:8px" src="/media/moqtopus-subgroup-receive.svg" alt="MsQuic sends subsequent bytes through StreamContext to SubgroupReceiver. DataPlane calls the app’s on_object() for each complete object."></a>
  </figure>
</div>

(See [Moqtopus Wiki](https://github.com/yatagai-mm/Moqtopus/wiki/Publisher-Wiki) for the detail)

Once the gate recognizes a subgroup, `SubgroupReceiver` takes its place as the stream's sink. From then on, MsQuic bypasses the transport adapter and hands new bytes straight to `StreamContext`, which calls `SubgroupReceiver::on_receive()`. Once an object is complete, `DataPlane` calls the app's `on_object()`.

If a whole object arrives in one buffer, Moqtopus can already pass a view of the payload straight to `on_object()` without copying anything.

But say the first receive callback only delivers 2 KB of a 140 KB object. In the original implementation, Moqtopus gives the buffer back to MsQuic when the callback returns. So it copies those 2 KB into a vector and appends the rest as it comes in. By the time the app sees the object, Moqtopus has copied all 140 KB.

What if Moqtopus could tell MsQuic where to put the next chunk?

## Giving MsQuic a ring buffer

MsQuic calls this app-owned buffer mode. When the peer opens a unidirectional stream, Moqtopus allocates 512 KiB of memory and manages it as a ring buffer. It hands the first 256 KiB to MsQuic via `StreamProvideReceiveBuffers()`. According to the [MsQuic docs](https://github.com/microsoft/msquic/blob/v2.6.0/docs/Streams.md#app-owned-buffer-mode), the application “regains full ownership of a buffer” once it's received notifications for all the bytes in that buffer and accepted them. It might work to hand over all 512 KiB at once and reuse the first half as soon as it's been consumed. But MsQuic doesn't guarantee that, so Moqtopus just hands over half the ring at a time.

MsQuic just gets a list of pointers and lengths. When MsQuic starts running low on space, Moqtopus gives it more, wrapping back to the beginning if necessary.

The tricky part is figuring out what's free. Think about the case where MsQuic is done with a 256 KiB range, but the last 10 KiB belong to an unfinished object. The parser holds on to those 10 KiB, and Moqtopus can give the first 246 KiB back to MsQuic right away. If MsQuic needs more space than the ring has free, Moqtopus allocates a temporary buffer for the difference.

Moqtopus always gives the app a single view of the payload. Take a 140 KiB payload and call the first 80 KiB A and the remaining 60 KiB B.

<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,420px),1fr));gap:24px;width:min(96vw,1240px);position:relative;left:50%;transform:translateX(-50%);margin:16px 0;text-align:center">
  <figure style="margin:0">
    <figcaption><strong>1. A and B are contiguous</strong></figcaption>
    <a href="/media/moqtopus-ring-contiguous.svg"><img style="display:block;width:100%;margin-top:8px" src="/media/moqtopus-ring-contiguous.svg" alt="A ends at 256 KiB and B starts there. Moqtopus passes a view of both pieces in the ring to on_object() without copying."></a>
  </figure>
  <figure style="margin:0">
    <figcaption><strong>2. The payload wraps around</strong></figcaption>
    <a href="/media/moqtopus-ring-wrapped.svg"><img style="display:block;width:100%;margin-top:8px" src="/media/moqtopus-ring-wrapped.svg" alt="A ends at 512 KiB and B starts at zero. Moqtopus copies A and then B into a scratch buffer and passes a view of it to on_object()."></a>
  </figure>
</div>

Crossing the 256 KiB mark is fine. A and B are still next to each other in memory, so Moqtopus can pass the app a view into the ring.

At the end of the ring, B wraps back to the beginning. As soon as Moqtopus knows the payload won't fit contiguously, it starts copying the payload into a scratch buffer and appends the rest as it arrives. That's where the copy happens. In both cases the view expires when `on_object()` returns.

## Did it work?

I ran the publisher, a MOQtail relay and the subscriber on my MacBook M5 Pro. The connection is all local because the transmission delay doesn't matter here. The publisher publishes 429 frames (6,864 objects) of point-cloud frames at 60 fps, about 734 Mbps. A 2 MiB receive window per stream and 16 MiB per connection are set for the subscriber. I ran each version four times for CPU and RSS, then another four times for profiling. Here are the medians:

| Subscriber metric | Original | Ring |
|---|---:|---:|
| Payload copied | 656 MB | 171 MB |
| Zero-copy objects | 14.5% | 82.4% |
| Subscriber CPU (one core = 100%) | 33.06% | 33.21% |
| Peak RSS | 16.11 MiB | 29.95 MiB |
| First receive to `on_object()` (p50) | 1.199 ms | 1.200 ms |
| First receive to `on_object()` (p95) | 3.141 ms | 3.196 ms |
| Last receive to `on_object()` (p95) | 0.50 µs | 0.50 µs |

I was hoping to save some memory too. In hindsight, 656 MB was how much Moqtopus copied over seven seconds. It kept reusing the same vector on each stream. Now each stream has its own 512 KiB ring, and Moqtopus still needs scratch space when an object wraps. None of the rings needed extra receive storage in these runs, yet peak RSS almost doubled.

## What about CPU time reduction

For example, one of the 140 KB objects in my experiment arrived in 82 separate receive events. Moqtopus managed to deliver the entire object without a single payload copy. From the first receive event to `on_object()`, it took 1.67 ms. From the last one, it took 0.166 **microseconds**.

I'd been picturing a big 140 KB copy standing between the last packet and `on_object()`. But even in the original version, Moqtopus had already copied most of the object by the time the last chunk arrived. So I was mostly timing how long it took the rest of the object to arrive.

Still, surely copying half a gigabyte less would save the subscriber some CPU time?

I ran the subscriber under Instruments' Time Profiler four times per version. Here's where the CPU samples landed during the transfer.

| Subscriber CPU samples | Original | Ring |
|---|---:|---:|
| UDP send and receive | 48.6% | 48.1% |
| `kevent` | 14.7% | 14.6% |
| QUIC packet crypto | 7.3% | 7.8% |
| Subgroup payload copies and vector inserts | **0.77%** | **0.36%** |

That last row is a rough estimate. I counted recognizable copy and vector operations inside `SubgroupReceiver`.

So the copy actually got cheaper, but it was just taking up **less than 1%** of the subscriber's CPU samples to begin with. Meanwhile, UDP sends, receives and `kevent` accounted for about 63% in both versions.

I was thinking of implementing [Double-mapped Ring Buffer](https://www.kernel.org/doc/html/latest/bpf/ringbuf.html) or some cool stuff, but knowing that it wouldn't make any performance improvement, I'll just work on my graduation thesis instead. The deadline is in a week...
