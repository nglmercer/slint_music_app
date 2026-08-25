import { AsyncFileDialog } from "./index";
export const selectFolder = async (title: string) => {
  try {
    const dialog = new AsyncFileDialog();
    dialog.setTitle(title);
    
    const selectedFolder = await dialog.pickFolder();
    return selectedFolder;
  } catch (error) {
    console.error({error});
    return null;
  }
};
