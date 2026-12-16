---
title: Why MoQ is Nice for Volumetric Video Streaming
date: 2026-12-25
category: Computer
description: Transport requirements for VV streaming and how MoQ fits
ogp: vv-with-moq
---

Happy MoQristmas! 🎄🎄

My ongoing graduation thesis has been absolutely NUTS (in a bad way). But I'm writing a blog post anyway as a professional procrastinator.

## Volumetric video and viewport-adaptive streaming
The thesis is about sports volumetric video (VV) streaming over MoQ. VV is a type of video where you can watch the scene from any position and angle. Although there are several formats for representing VV, I'm assuming point clouds here.

As you can imagine, representing each frame as a point cloud takes far more data than regular 2D video does. My dataset has several quality levels, and streaming high-quality VV requires over 2 Gbps, which is more than a typical home Wi-Fi network can handle. So the general approach to streaming point-cloud VV is what's called viewport-adaptive streaming.

In viewport-adaptive streaming, a VV publisher splits the scene into spatial segments and transmits only the parts within a viewer's field of view. The figure below shows how I divide up the baseball field and how a viewer's field of view (FoV) determines which segments are selected.

<div class="stadium-figures">
  <img src="/media/stadium-segments.png" alt="stadium segments">
  <img src="/media/viewport-adaptive-example.png" alt="viewport-adaptive streaming example">
</div>

On the left (top on mobile), the baseball field is divided into spatial segments. On the right (bottom on mobile), the wedge shows the viewer's field of view, and the dark purple segments fall within it.

To reduce motion-to-photon latency, the viewer usually predicts its FoV a few frames ahead and requests the segments within it. Pretty much any low-latency media protocol such as WebRTC or LL-HLS/DASH, as well as MoQ, can handle this type of request-reply mechanism.

## Explicit request vs implicit adaptation

A publisher in viewport-adaptive streaming typically has several levels of detail (LODs) for each frame. It prunes the point cloud to create a base layer and uses the remaining points for enhancement layers. In this case, the viewer has to determine which layers to request based on the estimated bandwidth and the estimated bitrate of each layer of each segment. This is kinda hard because even in 2D video, [predicting the bitrate at a given quality level](https://ieeexplore.ieee.org/document/11359530) is tricky. With VV, it's even harder. Imagine a runner stealing second. As the runner crosses from one segment into the next, the bitrate can drop sharply in the first segment and spike in the second, even at the same quality level.

Instead of predicting the bitrate on the viewer side, we could delegate the work to the server because the server already knows the size of each segment in the next frame. It also knows how much room is left in its congestion window, so it knows how much more data it can send without waiting for ACKs. That gives us a much cleaner separation of responsibilities. The viewer only needs to tell the server how to prioritize the segments based on its FoV and update those priorities when the FoV changes. The server decides which segments to send first based on those priorities, the segment sizes, and the space left in its congestion window.

Doing this type of priority control with WebRTC or LL-HLS/DASH is quite challenging and backbreaking.

With segment-based protocols like LL-HLS and DASH, the player typically picks a rendition or representation before requesting a chunk of media. HTTP does let you [reprioritize an outstanding request](https://www.rfc-editor.org/rfc/rfc9218#section-7), but that priority only applies to that request. If you bundle several spatial segments into one chunk, you can't prioritize them individually over HTTP. If you give each one its own URL, the player has to keep mapping FoV changes to priorities across all those requests, and it's still the player picking the quality.

With WebRTC, [priorities govern how the sender shares bandwidth across flows](https://www.rfc-editor.org/rfc/rfc8835#section-4.1). If you send all the spatial segments over a single data channel, they all share the same priority. Even if you use a separate channel for each segment, you still need your own way for the viewer to signal FoV changes and for the server to translate them into a send order for each frame.

## Implicit adaptation with MoQ
As [Freeman et al.](https://dl.acm.org/doi/10.1145/3789239.3793296) have already shown, MoQ does this pretty well. MoQ offers flexible priority control, so a subscriber can specify and update the priority for each track separately.

A publisher publishes each layer of each spatial segment as a separate track. The subscriber subscribes to each track once and uses `REQUEST_UPDATE` to adjust priorities as its FoV changes. The server can then send the base layers for visible segments first and fit in as many enhancement layers as the available bandwidth allows. This way, the subscriber only has to set the priority instead of explicitly requesting a specific quality level for each segment.

`OBJECT_DELIVERY_TIMEOUT` and `SUBGROUP_DELIVERY_TIMEOUT` are also helpful here, though they're not a perfect fit. In live video streaming, sending old frames the viewer can no longer use is a waste of bandwidth. Giving those frames a lower priority just puts them further back in the queue. At some point, we want to stop sending them altogether.

Here's how [MoQ's delivery timeouts](https://datatracker.ietf.org/doc/html/draft-ietf-moq-transport#section-5.2) work for subgroup streams. With `OBJECT_DELIVERY_TIMEOUT`, the relay checks how long it's been since it received the object's header before handing the object off to QUIC. With `SUBGROUP_DELIVERY_TIMEOUT`, the timer starts when the relay receives the FIN for the subgroup and can cut off retransmissions even after the relay has sent all the data. In either case, a timeout resets the whole stream.

The catch is that neither timer is tied to the viewer's playout deadline. Even if all the layers belong to the same frame, their timers can start at different times. On a related note, Aman Sharma at Meta has proposed [end-to-end delivery timeouts for MoQ](https://datatracker.ietf.org/doc/html/draft-sharma-moq-end-to-end-delivery-timeout-00). Each relay uses the first object's timestamp as a reference, so any extra delay that builds up upstream counts against the timeout for later objects. That still leaves us with a separate timeline for each subscription.

## Dynamically changing viewports in sports VV
As I mentioned in the first section, I've been working on sports VV. In sports, viewers follow the ball or the players, so their viewports shift way more drastically than in VV of a single object or a scene in a small room. Existing research on viewport-adaptive streaming does not take into account this type of dynamic viewport movement, which calls for frequent priority updates. This is the problem I've been tackling. The relay needs to adjust the sending order as priorities change, and that comes down to stream scheduling in QUIC.

I want to present my proposed approach in a proper conference paper rather than in this blog post. Hopefully it'll be published in a few months if it gets accepted and if I can write it up in the first place. But you get the idea of MoQ's benefits for viewport-adaptive streaming.

It's time to work on what I'm supposed to be doing right now, so this blog post ends here.
