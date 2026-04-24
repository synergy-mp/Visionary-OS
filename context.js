/**
 * context.js - Environment Understanding and AI Context hfkaskjfdh . vbajkbnknsn
 * 
 */

class ContextEngine {
    constructor() {
        this.sceneHistory = [];
        this.maxHistory = 3;
    }

    /**
     * Stores the last 3 scene descriptions in a rolling array.
     * @param {Object} sceneData - {description: string, urgency: number, hazard: boolean}
     */
    addScene(sceneData) {
        this.sceneHistory.push(sceneData);
        if (this.sceneHistory.length > this.maxHistory) {
            this.sceneHistory.shift();
        }
        console.log(`ContextEngine: Scene added. History size: ${this.sceneHistory.length}`);
    }

    /**
     * Compares current scene with previous, returns a string describing what CHANGED.
     * If nothing significant changed, returns null.
     * Note: In a real app, this would use AI or NLP to compare. For now, we'll return a simple change detection placeholder.
     * @returns {string|null}
     */
    getChangeNarrative() {
        if (this.sceneHistory.length < 2) return null;

        const current = this.sceneHistory[this.sceneHistory.length - 1];
        const previous = this.sceneHistory[this.sceneHistory.length - 2];

        // Simple comparison logic (can be enhanced with AI/NLP later)
        if (current.description !== previous.description) {
            // Check for urgency increases or specific changes
            if (current.urgency > previous.urgency) {
                return `Situation is more urgent: ${current.description}`;
            }
            if (current.hazard && !previous.hazard) {
                return `A new hazard detected: ${current.description}`;
            }
            return current.description;
        }

        return null;
    }

    /**
     * Returns true if urgency > 6 OR hazard is true.
     * @param {Object} sceneData
     * @returns {boolean}
     */
    isUrgent(sceneData) {
        return sceneData.urgency > 6 || sceneData.hazard === true;
    }

    /**
     * Returns the last 3 descriptions as context for the next API call.
     * @returns {string}
     */
    getContextSummary() {
        return this.sceneHistory
            .map((scene, index) => `Frame ${index + 1}: ${scene.description}`)
            .join(" | ");
    }
}

// Export an instance
export const contextEngine = new ContextEngine();
