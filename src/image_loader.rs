use std::path::Path;

#[derive(Clone, Debug, PartialEq)]
pub struct RgbaImageData {
    pub width: u32,
    pub height: u32,
    pub data: Vec<u8>,
}

#[derive(Debug, thiserror::Error)]
pub enum ImageError {
    #[error("unable to read image: {0}")]
    Io(#[from] std::io::Error),
    #[error("unable to decode image: {0}")]
    Decode(#[from] image::ImageError),
}

pub fn load_image_from_file(
    path: &Path,
    max_dimension: u32,
) -> Result<Option<RgbaImageData>, ImageError> {
    if !path.is_file() {
        return Ok(None);
    }

    let bytes = std::fs::read(path)?;
    decode_image(&bytes, max_dimension)
}

pub fn decode_image(bytes: &[u8], max_dimension: u32) -> Result<Option<RgbaImageData>, ImageError> {
    if bytes.is_empty() {
        return Ok(None);
    }

    let mut image = image::load_from_memory(bytes)?.to_rgba8();
    let (width, height) = image.dimensions();
    if width == 0 || height == 0 {
        return Ok(None);
    }

    if max_dimension > 0 {
        let largest = width.max(height);
        if largest > max_dimension {
            let scale = max_dimension as f64 / largest as f64;
            let new_width = ((width as f64 * scale).round() as u32).max(1);
            let new_height = ((height as f64 * scale).round() as u32).max(1);
            image = image::imageops::resize(
                &image,
                new_width,
                new_height,
                image::imageops::FilterType::Lanczos3,
            );
        }
    }

    let (width, height) = image.dimensions();
    let data = image.into_raw();
    if data.len() != width as usize * height as usize * 4 {
        return Ok(None);
    }

    Ok(Some(RgbaImageData {
        width,
        height,
        data,
    }))
}

pub fn to_slint_image(image: &RgbaImageData) -> slint::Image {
    let buffer = slint::SharedPixelBuffer::<slint::Rgba8Pixel>::clone_from_slice(
        &image.data,
        image.width,
        image.height,
    );
    slint::Image::from_rgba8(buffer)
}

pub fn empty_image() -> slint::Image {
    slint::Image::default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageBuffer, Rgb};

    #[test]
    fn decodes_rgba_pixels() {
        let source = ImageBuffer::from_pixel(3, 2, Rgb([10, 20, 30]));
        let mut encoded = Vec::new();
        image::DynamicImage::ImageRgb8(source)
            .write_to(
                &mut std::io::Cursor::new(&mut encoded),
                image::ImageFormat::Png,
            )
            .unwrap();

        let decoded = decode_image(&encoded, 0).unwrap().unwrap();
        assert_eq!((decoded.width, decoded.height), (3, 2));
        assert_eq!(decoded.data.len(), 3 * 2 * 4);
        assert_eq!(decoded.data[3], 255);
    }

    #[test]
    fn bounds_thumbnail_without_enlargement() {
        let source = ImageBuffer::from_pixel(300, 200, Rgb([40, 50, 60]));
        let mut encoded = Vec::new();
        image::DynamicImage::ImageRgb8(source)
            .write_to(
                &mut std::io::Cursor::new(&mut encoded),
                image::ImageFormat::Png,
            )
            .unwrap();

        let thumbnail = decode_image(&encoded, 64).unwrap().unwrap();
        assert_eq!((thumbnail.width, thumbnail.height), (64, 43));
    }

    #[test]
    fn missing_image_is_empty() {
        assert!(decode_image(&[], 64).unwrap().is_none());
        let image = empty_image();
        assert_eq!(image.size().width, 0);
        assert_eq!(image.size().height, 0);
    }
}
