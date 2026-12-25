#!/usr/bin/env ruby
# frozen_string_literal: true

require "rubygems"
gem "pinterest-dl", "= 2.5.0"
require "pinterest-dl"
require "json"

begin
  query = ARGV.fetch(0, "").to_s.strip
  limit = Integer(ARGV.fetch(1, "60"), 10)

  abort "query must not be empty" if query.empty?
  abort "limit must be between 1 and 120" unless limit.between?(1, 120)

  pins = PinterestDL.search(query, limit: limit, type: :image)
  results = pins.filter_map do |pin|
    image_url = pin[:image_url] || pin["image_url"]
    next unless image_url.is_a?(String) && !image_url.empty?

    id = pin[:id] || pin["id"]
    raw_pin_url = pin[:pin_url] || pin["pin_url"]
    pin_url = if raw_pin_url.to_s.match?(%r{\\Ahttps://(?:www\\.)?pinterest\\.com/pin/\\d+/?\\z}i)
                raw_pin_url
              elsif id.to_s.match?(/\\A\\d+\\z/)
                "https://www.pinterest.com/pin/#{id}/"
              end

    {
      id: id,
      url: image_url,
      pinUrl: pin_url,
      title: pin[:title] || pin["title"] || "",
      description: pin[:description] || pin["description"] || "",
      animated: image_url.match?(/\\.gif(?:[?#]|$)/i)
    }
  end

  STDOUT.write(JSON.generate(results))
rescue StandardError => error
  warn "[pinterest-dl] #{error.class}: #{error.message}"
  exit 1
end
