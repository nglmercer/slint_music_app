import { AsyncFileDialog } from "./index";
export const selectFolder = async () => {
  try {
    const dialog = new AsyncFileDialog();
    dialog.setTitle("Select a Folder");
    
    const selectedFolder = await dialog.pickFolder();
    return selectedFolder;
  } catch (error) {
    console.error({error});
    return null;
  }
};
