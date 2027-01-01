package main

// adaptiveWebPQualities returns descending quality attempts while preserving
// the caller's requested quality as the first attempt. CPU and Go parallelism
// settings are deliberately not modified here.
func adaptiveWebPQualities(requested int) []int {
	if requested < 1 {
		requested = 1
	}
	if requested > 100 {
		requested = 100
	}

	qualities := []int{requested}
	for quality := requested - 10; quality >= 25; quality -= 10 {
		qualities = append(qualities, quality)
	}
	if qualities[len(qualities)-1] != 25 && requested > 25 {
		qualities = append(qualities, 25)
	}
	return qualities
}


// adaptiveGIFWebPQualities keeps the original, unbounded GIF quality ladder.
func adaptiveGIFWebPQualities(requested int) []int {
	return adaptiveWebPQualities(requested)
}

// videoAdaptiveWebPQualities bounds expensive video re-encodes to four attempts.
func videoAdaptiveWebPQualities(requested int) []int {
	qualities := adaptiveWebPQualities(requested)
	if len(qualities) > 4 {
		qualities = qualities[:4]
	}
	return qualities
}
