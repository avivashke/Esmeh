import type { CustomTurnConfig } from './storage'

export const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.cloudflare.com:3478' },
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' }
]

export async function fetchIceServers(customTurn?: CustomTurnConfig): Promise<{ iceServers: RTCIceServer[]; hasTurn: boolean }> {
  const servers: RTCIceServer[] = []
  let hasTurn = false

  if (customTurn?.url?.trim()) {
    servers.push({
      urls: customTurn.url.trim(),
      username: customTurn.username?.trim() || undefined,
      credential: customTurn.credential?.trim() || undefined
    })
    hasTurn = true
  }

  try {
    const controller = new AbortController()
    const timer = window.setTimeout(() => controller.abort(), 3500)
    const res = await fetch('/api/ice', { signal: controller.signal, cache: 'no-store' })
    window.clearTimeout(timer)
    if (res.ok) {
      const data = (await res.json()) as { iceServers?: RTCIceServer[]; hasTurn?: boolean }
      if (Array.isArray(data.iceServers) && data.iceServers.length > 0) {
        servers.push(...data.iceServers)
        if (data.hasTurn) hasTurn = true
        return { iceServers: servers, hasTurn }
      }
    }
  } catch {
    // fallback to defaults
  }

  servers.push(...DEFAULT_ICE_SERVERS)
  return { iceServers: servers, hasTurn }
}

/**
 * Creates a silent MediaStreamAudioTrack without requesting microphone permissions.
 * Attaching this on the Viewer side ensures the audio transceiver negotiates `sendrecv`
 * immediately on iOS Safari & Chrome, enabling 0ms replaceTrack() Talk-Back with ZERO SDP renegotiation!
 */
export function createSilentAudioTrack(): { track: MediaStreamTrack; cleanup: () => void } | null {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    const ctx = new AudioCtx()
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    gain.gain.value = 0
    const dst = ctx.createMediaStreamDestination()
    osc.connect(gain)
    gain.connect(dst)
    osc.start()
    const track = dst.stream.getAudioTracks()[0]
    if (!track) {
      ctx.close().catch(() => {})
      return null
    }
    return {
      track,
      cleanup: () => {
        try {
          osc.stop()
          track.stop()
          ctx.close().catch(() => {})
        } catch {
          // ignore
        }
      }
    }
  } catch {
    return null
  }
}

export interface PeerSessionCallbacks {
  onIceCandidate: (candidate: RTCIceCandidateInit) => void
  onRemoteStream: (stream: MediaStream) => void
  onStateChange?: (state: RTCPeerConnectionState) => void
  onIceStateChange?: (state: RTCIceConnectionState) => void
}

/**
 * Wrapper around RTCPeerConnection that handles:
 * - ICE candidate buffering until remoteDescription is set (fixes race conditions)
 * - Clean track attachment & bidirectional audio transceiver for instant talk-back
 * - Safe remote stream aggregation across browsers (iOS Safari, Android 10/11 Chrome)
 */
export class PeerSession {
  readonly pc: RTCPeerConnection
  private pendingIce: RTCIceCandidateInit[] = []
  private remoteStream = new MediaStream()
  private emittedRemote = false
  private closed = false

  constructor(iceServers: RTCIceServer[], callbacks: PeerSessionCallbacks) {
    this.pc = new RTCPeerConnection({
      iceServers,
      iceCandidatePoolSize: 4
    })

    this.pc.onicecandidate = (ev) => {
      if (ev.candidate && !this.closed) {
        callbacks.onIceCandidate(ev.candidate.toJSON())
      }
    }

    this.pc.ontrack = (ev) => {
      if (this.closed) return
      const tracks = ev.streams[0] ? ev.streams[0].getTracks() : [ev.track]
      for (const track of tracks) {
        const alreadyExists = this.remoteStream.getTracks().some((t) => t.id === track.id)
        if (!alreadyExists) {
          this.remoteStream.addTrack(track)
        }
      }
      if (!this.emittedRemote) {
        this.emittedRemote = true
      }
      callbacks.onRemoteStream(this.remoteStream)
    }

    this.pc.onconnectionstatechange = () => {
      if (!this.closed) callbacks.onStateChange?.(this.pc.connectionState)
    }

    this.pc.oniceconnectionstatechange = () => {
      if (!this.closed) callbacks.onIceStateChange?.(this.pc.iceConnectionState)
    }
  }

  /**
   * Used by Tablet (Device): adds camera video (sendonly) and microphone audio (sendrecv
   * so Viewer can send Talk-Back audio on the same transceiver without renegotiation).
   */
  attachDeviceStream(stream: MediaStream) {
    const videoTrack = stream.getVideoTracks()[0]
    const audioTrack = stream.getAudioTracks()[0]

    if (videoTrack) {
      this.pc.addTransceiver(videoTrack, {
        direction: 'sendonly',
        streams: [stream]
      })
    }
    if (audioTrack) {
      this.pc.addTransceiver(audioTrack, {
        direction: 'sendrecv',
        streams: [stream]
      })
    } else {
      this.pc.addTransceiver('audio', { direction: 'recvonly' })
    }
  }

  /**
   * Replace outgoing video/audio track on Tablet (e.g. when flipping camera or changing resolution).
   */
  async replaceDeviceTracks(stream: MediaStream) {
    const newVideo = stream.getVideoTracks()[0]
    const newAudio = stream.getAudioTracks()[0]
    for (const sender of this.pc.getSenders()) {
      if (sender.track?.kind === 'video' && newVideo) {
        await sender.replaceTrack(newVideo)
      } else if (sender.track?.kind === 'audio' && newAudio) {
        await sender.replaceTrack(newAudio)
      }
    }
  }

  /**
   * Finds the audio RTCRtpSender on Viewer for instant Talk-Back replaceTrack().
   */
  getAudioSender(): RTCRtpSender | null {
    const transceivers = this.pc.getTransceivers()
    const audioTr = transceivers.find(
      (t) => t.receiver.track?.kind === 'audio' || t.sender.track?.kind === 'audio'
    )
    if (audioTr) return audioTr.sender
    return this.pc.getSenders().find((s) => s.track?.kind === 'audio') || null
  }

  async createOffer(iceRestart = false): Promise<RTCSessionDescriptionInit> {
    const offer = await this.pc.createOffer({ iceRestart })
    await this.pc.setLocalDescription(offer)
    return this.pc.localDescription || offer
  }

  async acceptOfferAndCreateAnswer(
    sdp: RTCSessionDescriptionInit,
    viewerSilentAudioTrack?: MediaStreamTrack | null
  ): Promise<RTCSessionDescriptionInit> {
    // Handle glare safely if already in have-local-offer
    if (this.pc.signalingState !== 'stable') {
      await this.pc.setLocalDescription({ type: 'rollback' }).catch(() => {})
    }
    await this.pc.setRemoteDescription(new RTCSessionDescription(sdp))

    // Configure Viewer's audio transceiver as sendrecv with silent track for instant Talk-Back
    if (viewerSilentAudioTrack) {
      const audioTr = this.pc.getTransceivers().find((t) => t.receiver.track?.kind === 'audio')
      if (audioTr) {
        audioTr.direction = 'sendrecv'
        if (!audioTr.sender.track) {
          await audioTr.sender.replaceTrack(viewerSilentAudioTrack).catch(() => {})
        }
      }
    }

    await this.flushPendingIce()
    const answer = await this.pc.createAnswer()
    await this.pc.setLocalDescription(answer)
    return this.pc.localDescription || answer
  }

  async acceptAnswer(sdp: RTCSessionDescriptionInit) {
    if (this.pc.signalingState !== 'have-local-offer') return
    await this.pc.setRemoteDescription(new RTCSessionDescription(sdp))
    await this.flushPendingIce()
  }

  async addIceCandidate(candidate: RTCIceCandidateInit) {
    if (this.closed) return
    if (!this.pc.remoteDescription) {
      this.pendingIce.push(candidate)
      return
    }
    try {
      await this.pc.addIceCandidate(new RTCIceCandidate(candidate))
    } catch {
      // ignore benign race candidates
    }
  }

  private async flushPendingIce() {
    if (!this.pc.remoteDescription || this.pendingIce.length === 0) return
    const queued = this.pendingIce.splice(0, this.pendingIce.length)
    for (const c of queued) {
      try {
        await this.pc.addIceCandidate(new RTCIceCandidate(c))
      } catch {
        // ignore stale candidate
      }
    }
  }

  close() {
    this.closed = true
    this.pendingIce = []
    try {
      this.pc.close()
    } catch {
      // ignore
    }
  }
}
