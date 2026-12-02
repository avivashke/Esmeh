export const ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' }
]

export function createPeerConnection(onIce: (c: RTCIceCandidate) => void) {
  const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS })
  pc.onicecandidate = (e) => {
    if (e.candidate) onIce(e.candidate)
  }
  pc.onconnectionstatechange = () => {
    // eslint-disable-next-line no-console
    console.log('pc state', pc.connectionState)
  }
  return pc
}

export async function makeOffer(pc: RTCPeerConnection) {
  const offer = await pc.createOffer()
  await pc.setLocalDescription(offer)
  return offer
}

export async function makeAnswer(pc: RTCPeerConnection) {
  const answer = await pc.createAnswer()
  await pc.setLocalDescription(answer)
  return answer
}

export function addStreamTracks(pc: RTCPeerConnection, stream: MediaStream) {
  stream.getTracks().forEach((t) => pc.addTrack(t, stream))
}

export function attachRemoteStream(pc: RTCPeerConnection, cb: (s: MediaStream) => void) {
  let remote: MediaStream | null = null
  pc.ontrack = (e) => {
    if (!remote) {
      remote = new MediaStream()
      cb(remote)
    }
    e.streams[0]?.getTracks().forEach((t) => remote!.addTrack(t))
    if (!e.streams[0]) remote.addTrack(e.track)
  }
}
