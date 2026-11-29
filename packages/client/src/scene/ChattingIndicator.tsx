import { Html } from "@react-three/drei";
import "./bubbles.css";

/**
 * The "chatting" indicator over a player and the NPC they talk to (build plan M23, GDD §8.1):
 * bystanders see who is in a conversation. A small bubble of three bouncing dots (still with
 * reduced motion), a DOM overlay like the chat bubbles (no draw calls).
 */
export function ChattingIndicator({ y }: { y: number }) {
  return (
    <Html position={[0, y, 0]} center zIndexRange={[19, 0]}>
      <div className="hv-bubble hv-bubble--chatting" aria-hidden="true">
        <div className="hv-bubble__body">
          <span className="hv-bubble-dots">
            <span />
            <span />
            <span />
          </span>
        </div>
        <span className="hv-bubble__tail" />
      </div>
    </Html>
  );
}
