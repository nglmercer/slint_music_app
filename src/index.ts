import * as slint from "slint-ui";
import type { SlintModule } from "./types/type";
import { selectFolder } from "./rfd/main";
import { scanExternalFolder } from "./files/scanner";
import type { Song } from "./types/type";
import { storage } from "./files/storage";
async function main() {
    let songs: Song[] = await storage.get<Song[]>("songs") || [];
    try {
        const ui = (await slint.loadFile("src/ui/main.slint")) as unknown as SlintModule;
        const window = new ui.MainWindow();
        const state = window.PlayerState; 
        console.log({state,ui,window})
        if (state) {
          console.log(state.progress)
        }
            state.toggle_play = () => {
                state.is_playing = !state.is_playing; // 
                console.log("Is Playing:", state.is_playing);
            };
            state.playlist = songs;
            state.add_song = async() => {
                try {

                    const data = await selectFolder()
                    if (!data)return;
                    songs = await scanExternalFolder(data.path())
                    state.playlist = songs;
                    await storage.set("songs", songs);
                    console.log('add_to_playlist',data.name(),data.path())
                    const keys = songs.map((e) =>{
                        return Object.keys(e)
                    })
                    console.log({keys})
                }catch(e){
                    console.error({e})
                }
            }
            state.select_track = (index: number) => {
                state.current_index = index;
                const song = songs[index];
                if (song) {
                    state.current_title = song.title;
                    state.current_artist = song.artist;
                    state.current_album = song.album;
                    state.current_duration = song.duration;
                }
                console.log(index);
            }
            // Setting a property [cite: 2]
            state.progress = 0.5;

        await window.run();
    } catch (error) {
        console.error("Initialization Error:", error);
    }
}
main()