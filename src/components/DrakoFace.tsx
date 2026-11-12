/**
 * Punto de entrada de la mascota. La implementación vive en `./drako/`:
 * el motor de expresiones, las piezas SVG y las animaciones.
 */
export { DRAKO_MOODS, type DrakoMood, type LiveMood } from "./drako/moods";
export { DrakoFace, type DrakoFaceProps } from "./drako/DrakoFace";
export { drakoMood, moodForMessage, reactionMs, useDrakoMood } from "./drako/engine";
