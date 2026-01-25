import * as slint from "slint-ui";
import type { SlintModule } from "./types/type";

async function main() {
    try {
        const ui = (await slint.loadFile("src/ui/main.slint")) as unknown as SlintModule;
        const window = new ui.MainWindow();
        const state = window.PlayerState; 
        console.log({state,ui})
        if (state) {
          console.log(state.progress)
        }
            state.toggle_play = () => {
                state.is_playing = !state.is_playing; // 
                console.log("Is Playing:", state.is_playing);
            };

            // Setting a property [cite: 2]
            state.progress = 0.5;

        await window.run();
    } catch (error) {
        console.error("Initialization Error:", error);
    }
}
main()