export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  cms: {
    Tables: {
      article_authors: {
        Row: {
          article_id: string
          author_id: string
          position: number
        }
        Insert: {
          article_id: string
          author_id: string
          position?: number
        }
        Update: {
          article_id?: string
          author_id?: string
          position?: number
        }
        Relationships: [
          {
            foreignKeyName: "article_authors_article_id_fkey"
            columns: ["article_id"]
            isOneToOne: false
            referencedRelation: "articles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "article_authors_author_id_fkey"
            columns: ["author_id"]
            isOneToOne: false
            referencedRelation: "authors"
            referencedColumns: ["id"]
          },
        ]
      }
      article_tags: {
        Row: {
          article_id: string
          tag_id: string
        }
        Insert: {
          article_id: string
          tag_id: string
        }
        Update: {
          article_id?: string
          tag_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "article_tags_article_id_fkey"
            columns: ["article_id"]
            isOneToOne: false
            referencedRelation: "articles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "article_tags_tag_id_fkey"
            columns: ["tag_id"]
            isOneToOne: false
            referencedRelation: "tags"
            referencedColumns: ["id"]
          },
        ]
      }
      articles: {
        Row: {
          attribution: Json | null
          category_id: string | null
          content: string | null
          content_format: string
          cover_image_url: string | null
          cover_video_url: string | null
          created_at: string
          deleted_at: string | null
          description: string | null
          featured: boolean
          id: string
          published_at: string | null
          slug: string
          status: string
          title: string
          updated_at: string
        }
        Insert: {
          attribution?: Json | null
          category_id?: string | null
          content?: string | null
          content_format?: string
          cover_image_url?: string | null
          cover_video_url?: string | null
          created_at?: string
          deleted_at?: string | null
          description?: string | null
          featured?: boolean
          id?: string
          published_at?: string | null
          slug: string
          status?: string
          title: string
          updated_at?: string
        }
        Update: {
          attribution?: Json | null
          category_id?: string | null
          content?: string | null
          content_format?: string
          cover_image_url?: string | null
          cover_video_url?: string | null
          created_at?: string
          deleted_at?: string | null
          description?: string | null
          featured?: boolean
          id?: string
          published_at?: string | null
          slug?: string
          status?: string
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "articles_category_id_fkey"
            columns: ["category_id"]
            isOneToOne: false
            referencedRelation: "categories"
            referencedColumns: ["id"]
          },
        ]
      }
      authors: {
        Row: {
          bio: string | null
          created_at: string
          deleted_at: string | null
          id: string
          image_url: string | null
          name: string
          role: string | null
          slug: string
          socials: Json
          updated_at: string
        }
        Insert: {
          bio?: string | null
          created_at?: string
          deleted_at?: string | null
          id?: string
          image_url?: string | null
          name: string
          role?: string | null
          slug: string
          socials?: Json
          updated_at?: string
        }
        Update: {
          bio?: string | null
          created_at?: string
          deleted_at?: string | null
          id?: string
          image_url?: string | null
          name?: string
          role?: string | null
          slug?: string
          socials?: Json
          updated_at?: string
        }
        Relationships: []
      }
      categories: {
        Row: {
          created_at: string
          deleted_at: string | null
          description: string | null
          id: string
          name: string
          slug: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          deleted_at?: string | null
          description?: string | null
          id?: string
          name: string
          slug: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          deleted_at?: string | null
          description?: string | null
          id?: string
          name?: string
          slug?: string
          updated_at?: string
        }
        Relationships: []
      }
      tags: {
        Row: {
          created_at: string
          deleted_at: string | null
          description: string | null
          id: string
          name: string
          slug: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          deleted_at?: string | null
          description?: string | null
          id?: string
          name: string
          slug: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          deleted_at?: string | null
          description?: string | null
          id?: string
          name?: string
          slug?: string
          updated_at?: string
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      [_ in never]: never
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
  graphql_public: {
    Tables: {
      [_ in never]: never
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      graphql: {
        Args: {
          extensions?: Json
          operationName?: string
          query?: string
          variables?: Json
        }
        Returns: Json
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
  public: {
    Tables: {
      credit_allocations: {
        Row: {
          account_id: string
          created_at: string
          id: number
          operation_key: string
          owner: string
          post_id: string
          provider_post_id: string | null
          status: string
          type: string
          updated_at: string
          usage_id: number
        }
        Insert: {
          account_id: string
          created_at?: string
          id?: never
          operation_key: string
          owner: string
          post_id: string
          provider_post_id?: string | null
          status: string
          type: string
          updated_at?: string
          usage_id: number
        }
        Update: {
          account_id?: string
          created_at?: string
          id?: never
          operation_key?: string
          owner?: string
          post_id?: string
          provider_post_id?: string | null
          status?: string
          type?: string
          updated_at?: string
          usage_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "credit_allocations_usage_id_fkey"
            columns: ["usage_id"]
            isOneToOne: false
            referencedRelation: "team_credit_usage"
            referencedColumns: ["id"]
          },
        ]
      }
      limits: {
        Row: {
          code: string
          credits: number | null
          id: string
          post_limit: number | null
          x_credits: number | null
          x_link_credits: number | null
          x_link_post_limit: number | null
          x_post_limit: number | null
        }
        Insert: {
          code: string
          credits?: number | null
          id?: string
          post_limit?: number | null
          x_credits?: number | null
          x_link_credits?: number | null
          x_link_post_limit?: number | null
          x_post_limit?: number | null
        }
        Update: {
          code?: string
          credits?: number | null
          id?: string
          post_limit?: number | null
          x_credits?: number | null
          x_link_credits?: number | null
          x_link_post_limit?: number | null
          x_post_limit?: number | null
        }
        Relationships: []
      }
      projects: {
        Row: {
          auth_callback_url: string | null
          created_at: string | null
          created_by: string | null
          description: string | null
          id: string
          is_system: boolean
          name: string
          team_id: string
          updated_at: string | null
          updated_by: string | null
        }
        Insert: {
          auth_callback_url?: string | null
          created_at?: string | null
          created_by?: string | null
          description?: string | null
          id?: string
          is_system?: boolean
          name: string
          team_id: string
          updated_at?: string | null
          updated_by?: string | null
        }
        Update: {
          auth_callback_url?: string | null
          created_at?: string | null
          created_by?: string | null
          description?: string | null
          id?: string
          is_system?: boolean
          name?: string
          team_id?: string
          updated_at?: string | null
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "projects_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "projects_team_id_fkey"
            columns: ["team_id"]
            isOneToOne: false
            referencedRelation: "teams"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "projects_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      quickstart_x_publications: {
        Row: {
          account_id: string
          created_at: string
          final_text: string | null
          has_link: boolean
          id: number
          operation_key: string
          owner: string | null
          post_id: string
          provider_post_id: string | null
          result: Json | null
          state: string
          team_id: string
          updated_at: string
          window_id: number
        }
        Insert: {
          account_id: string
          created_at?: string
          final_text?: string | null
          has_link: boolean
          id?: never
          operation_key: string
          owner?: string | null
          post_id: string
          provider_post_id?: string | null
          result?: Json | null
          state: string
          team_id: string
          updated_at?: string
          window_id: number
        }
        Update: {
          account_id?: string
          created_at?: string
          final_text?: string | null
          has_link?: boolean
          id?: never
          operation_key?: string
          owner?: string | null
          post_id?: string
          provider_post_id?: string | null
          result?: Json | null
          state?: string
          team_id?: string
          updated_at?: string
          window_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "quickstart_x_publications_team_id_fkey"
            columns: ["team_id"]
            isOneToOne: false
            referencedRelation: "teams"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quickstart_x_publications_window_id_fkey"
            columns: ["window_id"]
            isOneToOne: false
            referencedRelation: "quickstart_x_usage_windows"
            referencedColumns: ["id"]
          },
        ]
      }
      quickstart_x_usage_windows: {
        Row: {
          backfilled_at: string | null
          end_at: string
          enforcement_enabled: boolean
          id: number
          limit_id: string | null
          link_limit: number | null
          start_at: string
          subscription_id: string
          synced_at: string
          team_id: string
          total_limit: number | null
        }
        Insert: {
          backfilled_at?: string | null
          end_at: string
          enforcement_enabled?: boolean
          id?: never
          limit_id?: string | null
          link_limit?: number | null
          start_at: string
          subscription_id: string
          synced_at: string
          team_id: string
          total_limit?: number | null
        }
        Update: {
          backfilled_at?: string | null
          end_at?: string
          enforcement_enabled?: boolean
          id?: never
          limit_id?: string | null
          link_limit?: number | null
          start_at?: string
          subscription_id?: string
          synced_at?: string
          team_id?: string
          total_limit?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "quickstart_x_usage_windows_limit_id_fkey"
            columns: ["limit_id"]
            isOneToOne: false
            referencedRelation: "limits"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quickstart_x_usage_windows_team_id_fkey"
            columns: ["team_id"]
            isOneToOne: false
            referencedRelation: "teams"
            referencedColumns: ["id"]
          },
        ]
      }
      social_post_configurations: {
        Row: {
          caption: string | null
          id: string
          post_id: string
          provider: Database["public"]["Enums"]["social_provider"] | null
          provider_connection_id: string | null
          provider_data: Json | null
        }
        Insert: {
          caption?: string | null
          id?: string
          post_id: string
          provider?: Database["public"]["Enums"]["social_provider"] | null
          provider_connection_id?: string | null
          provider_data?: Json | null
        }
        Update: {
          caption?: string | null
          id?: string
          post_id?: string
          provider?: Database["public"]["Enums"]["social_provider"] | null
          provider_connection_id?: string | null
          provider_data?: Json | null
        }
        Relationships: [
          {
            foreignKeyName: "social_post_configurations_post_id_fkey"
            columns: ["post_id"]
            isOneToOne: false
            referencedRelation: "social_posts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "social_post_configurations_provider_connection_id_fkey"
            columns: ["provider_connection_id"]
            isOneToOne: false
            referencedRelation: "social_provider_connections"
            referencedColumns: ["id"]
          },
        ]
      }
      social_post_media: {
        Row: {
          alt_text: string | null
          created_at: string
          external_id: string | null
          id: string
          index: number
          meta_data: Json | null
          post_id: string
          provider: Database["public"]["Enums"]["social_provider"] | null
          provider_connection_id: string | null
          skip_processing: boolean | null
          tags: Json | null
          thumbnail_timestamp_ms: number | null
          thumbnail_url: string | null
          updated_at: string
          url: string
        }
        Insert: {
          alt_text?: string | null
          created_at?: string
          external_id?: string | null
          id?: string
          index?: number
          meta_data?: Json | null
          post_id: string
          provider?: Database["public"]["Enums"]["social_provider"] | null
          provider_connection_id?: string | null
          skip_processing?: boolean | null
          tags?: Json | null
          thumbnail_timestamp_ms?: number | null
          thumbnail_url?: string | null
          updated_at?: string
          url: string
        }
        Update: {
          alt_text?: string | null
          created_at?: string
          external_id?: string | null
          id?: string
          index?: number
          meta_data?: Json | null
          post_id?: string
          provider?: Database["public"]["Enums"]["social_provider"] | null
          provider_connection_id?: string | null
          skip_processing?: boolean | null
          tags?: Json | null
          thumbnail_timestamp_ms?: number | null
          thumbnail_url?: string | null
          updated_at?: string
          url?: string
        }
        Relationships: [
          {
            foreignKeyName: "social_post_media_post_id_fkey"
            columns: ["post_id"]
            isOneToOne: false
            referencedRelation: "social_posts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "social_post_media_provider_connection_id_fkey"
            columns: ["provider_connection_id"]
            isOneToOne: false
            referencedRelation: "social_provider_connections"
            referencedColumns: ["id"]
          },
        ]
      }
      social_post_provider_connections: {
        Row: {
          created_at: string
          id: string
          post_id: string
          provider_connection_id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          id?: string
          post_id: string
          provider_connection_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          post_id?: string
          provider_connection_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "social_post_provider_connections_post_id_fkey"
            columns: ["post_id"]
            isOneToOne: false
            referencedRelation: "social_posts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "social_post_provider_connections_provider_connection_id_fkey"
            columns: ["provider_connection_id"]
            isOneToOne: false
            referencedRelation: "social_provider_connections"
            referencedColumns: ["id"]
          },
        ]
      }
      social_post_result_post_media: {
        Row: {
          id: string
          social_post_media_id: string
          social_post_result_id: string
        }
        Insert: {
          id?: string
          social_post_media_id: string
          social_post_result_id: string
        }
        Update: {
          id?: string
          social_post_media_id?: string
          social_post_result_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "social_post_result_post_media_social_post_media_id_fkey"
            columns: ["social_post_media_id"]
            isOneToOne: false
            referencedRelation: "social_post_media"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "social_post_result_post_media_social_post_result_id_fkey"
            columns: ["social_post_result_id"]
            isOneToOne: false
            referencedRelation: "social_post_results"
            referencedColumns: ["id"]
          },
        ]
      }
      social_post_results: {
        Row: {
          created_at: string
          details: Json | null
          error_message: string | null
          id: string
          post_id: string
          provider_connection_id: string
          provider_post_id: string | null
          provider_post_url: string | null
          success: boolean
          updated_at: string
        }
        Insert: {
          created_at?: string
          details?: Json | null
          error_message?: string | null
          id?: string
          post_id: string
          provider_connection_id: string
          provider_post_id?: string | null
          provider_post_url?: string | null
          success: boolean
          updated_at?: string
        }
        Update: {
          created_at?: string
          details?: Json | null
          error_message?: string | null
          id?: string
          post_id?: string
          provider_connection_id?: string
          provider_post_id?: string | null
          provider_post_url?: string | null
          success?: boolean
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "social_post_results_post_id_fkey"
            columns: ["post_id"]
            isOneToOne: false
            referencedRelation: "social_posts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "social_post_results_provider_connection_id_fkey"
            columns: ["provider_connection_id"]
            isOneToOne: false
            referencedRelation: "social_provider_connections"
            referencedColumns: ["id"]
          },
        ]
      }
      social_post_team_usage: {
        Row: {
          count: number
          end_at: string
          limit: number
          limit_id: string | null
          start_at: string
          team_id: string
        }
        Insert: {
          count?: number
          end_at: string
          limit: number
          limit_id?: string | null
          start_at: string
          team_id: string
        }
        Update: {
          count?: number
          end_at?: string
          limit?: number
          limit_id?: string | null
          start_at?: string
          team_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "social_post_team_usage_limit_id_fkey"
            columns: ["limit_id"]
            isOneToOne: false
            referencedRelation: "limits"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "social_post_team_usage_team_id_fkey"
            columns: ["team_id"]
            isOneToOne: false
            referencedRelation: "teams"
            referencedColumns: ["id"]
          },
        ]
      }
      social_posts: {
        Row: {
          api_key: string
          caption: string
          created_at: string
          external_id: string | null
          id: string
          post_at: string
          project_id: string
          status: Database["public"]["Enums"]["social_post_status"]
          updated_at: string
        }
        Insert: {
          api_key: string
          caption: string
          created_at?: string
          external_id?: string | null
          id?: string
          post_at?: string
          project_id: string
          status?: Database["public"]["Enums"]["social_post_status"]
          updated_at?: string
        }
        Update: {
          api_key?: string
          caption?: string
          created_at?: string
          external_id?: string | null
          id?: string
          post_at?: string
          project_id?: string
          status?: Database["public"]["Enums"]["social_post_status"]
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "social_posts_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
        ]
      }
      social_provider_app_credentials: {
        Row: {
          app_id: string | null
          app_secret: string | null
          created_at: string
          project_id: string
          provider: Database["public"]["Enums"]["social_provider"]
          updated_at: string
        }
        Insert: {
          app_id?: string | null
          app_secret?: string | null
          created_at?: string
          project_id: string
          provider: Database["public"]["Enums"]["social_provider"]
          updated_at?: string
        }
        Update: {
          app_id?: string | null
          app_secret?: string | null
          created_at?: string
          project_id?: string
          provider?: Database["public"]["Enums"]["social_provider"]
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "social_provider_app_credentials_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
        ]
      }
      social_provider_connection_oauth_data: {
        Row: {
          created_at: string | null
          id: string
          key: string
          key_id: string
          project_id: string
          provider: Database["public"]["Enums"]["social_provider"]
          updated_at: string | null
          value: string
        }
        Insert: {
          created_at?: string | null
          id?: string
          key: string
          key_id: string
          project_id: string
          provider: Database["public"]["Enums"]["social_provider"]
          updated_at?: string | null
          value: string
        }
        Update: {
          created_at?: string | null
          id?: string
          key?: string
          key_id?: string
          project_id?: string
          provider?: Database["public"]["Enums"]["social_provider"]
          updated_at?: string | null
          value?: string
        }
        Relationships: [
          {
            foreignKeyName: "social_provider_connection_oauth_data_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
        ]
      }
      social_provider_connection_pagination_data: {
        Row: {
          created_at: string | null
          id: string
          metadata: Json
          provider_connection_id: string
          updated_at: string | null
        }
        Insert: {
          created_at?: string | null
          id?: string
          metadata: Json
          provider_connection_id: string
          updated_at?: string | null
        }
        Update: {
          created_at?: string | null
          id?: string
          metadata?: Json
          provider_connection_id?: string
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "social_provider_connection_paginati_provider_connection_id_fkey"
            columns: ["provider_connection_id"]
            isOneToOne: false
            referencedRelation: "social_provider_connections"
            referencedColumns: ["id"]
          },
        ]
      }
      social_provider_connections: {
        Row: {
          access_token: string | null
          access_token_expires_at: string | null
          created_at: string
          external_id: string | null
          id: string
          project_id: string
          provider: Database["public"]["Enums"]["social_provider"]
          refresh_token: string | null
          refresh_token_expires_at: string | null
          social_provider_metadata: Json | null
          social_provider_profile_photo_url: string | null
          social_provider_user_id: string
          social_provider_user_name: string | null
          updated_at: string
        }
        Insert: {
          access_token?: string | null
          access_token_expires_at?: string | null
          created_at?: string
          external_id?: string | null
          id?: string
          project_id: string
          provider: Database["public"]["Enums"]["social_provider"]
          refresh_token?: string | null
          refresh_token_expires_at?: string | null
          social_provider_metadata?: Json | null
          social_provider_profile_photo_url?: string | null
          social_provider_user_id: string
          social_provider_user_name?: string | null
          updated_at?: string
        }
        Update: {
          access_token?: string | null
          access_token_expires_at?: string | null
          created_at?: string
          external_id?: string | null
          id?: string
          project_id?: string
          provider?: Database["public"]["Enums"]["social_provider"]
          refresh_token?: string | null
          refresh_token_expires_at?: string | null
          social_provider_metadata?: Json | null
          social_provider_profile_photo_url?: string | null
          social_provider_user_id?: string
          social_provider_user_name?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "social_provider_connections_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
        ]
      }
      system_social_provider_app_credentials: {
        Row: {
          app_id: string | null
          app_secret: string | null
          created_at: string
          id: string
          provider: Database["public"]["Enums"]["social_provider"]
          updated_at: string
        }
        Insert: {
          app_id?: string | null
          app_secret?: string | null
          created_at?: string
          id?: string
          provider: Database["public"]["Enums"]["social_provider"]
          updated_at?: string
        }
        Update: {
          app_id?: string | null
          app_secret?: string | null
          created_at?: string
          id?: string
          provider?: Database["public"]["Enums"]["social_provider"]
          updated_at?: string
        }
        Relationships: []
      }
      team_addons: {
        Row: {
          addon: Database["public"]["Enums"]["subscription_addon"]
          expires_at: string
          id: string
          team_id: string
        }
        Insert: {
          addon: Database["public"]["Enums"]["subscription_addon"]
          expires_at: string
          id?: string
          team_id: string
        }
        Update: {
          addon?: Database["public"]["Enums"]["subscription_addon"]
          expires_at?: string
          id?: string
          team_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "team_addons_team_id_fkey"
            columns: ["team_id"]
            isOneToOne: false
            referencedRelation: "teams"
            referencedColumns: ["id"]
          },
        ]
      }
      team_credit_usage: {
        Row: {
          credit_limit: number | null
          credits_used: number
          end_at: string
          id: number
          start_at: string
          team_id: string
          x_credit_limit: number | null
          x_credits_used: number
          x_link_credit_limit: number | null
          x_link_credits_used: number
        }
        Insert: {
          credit_limit?: number | null
          credits_used?: number
          end_at: string
          id?: never
          start_at: string
          team_id: string
          x_credit_limit?: number | null
          x_credits_used?: number
          x_link_credit_limit?: number | null
          x_link_credits_used?: number
        }
        Update: {
          credit_limit?: number | null
          credits_used?: number
          end_at?: string
          id?: never
          start_at?: string
          team_id?: string
          x_credit_limit?: number | null
          x_credits_used?: number
          x_link_credit_limit?: number | null
          x_link_credits_used?: number
        }
        Relationships: [
          {
            foreignKeyName: "team_credit_usage_team_id_fkey"
            columns: ["team_id"]
            isOneToOne: false
            referencedRelation: "teams"
            referencedColumns: ["id"]
          },
        ]
      }
      team_entitlements: {
        Row: {
          end_at: string | null
          limit_id: string | null
          observed_at: string
          start_at: string | null
          status: string
          subscription_id: string | null
          team_id: string
          upgradable: boolean
        }
        Insert: {
          end_at?: string | null
          limit_id?: string | null
          observed_at: string
          start_at?: string | null
          status: string
          subscription_id?: string | null
          team_id: string
          upgradable?: boolean
        }
        Update: {
          end_at?: string | null
          limit_id?: string | null
          observed_at?: string
          start_at?: string | null
          status?: string
          subscription_id?: string | null
          team_id?: string
          upgradable?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "team_entitlements_limit_id_fkey"
            columns: ["limit_id"]
            isOneToOne: false
            referencedRelation: "limits"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "team_entitlements_team_id_fkey"
            columns: ["team_id"]
            isOneToOne: true
            referencedRelation: "teams"
            referencedColumns: ["id"]
          },
        ]
      }
      team_notifications: {
        Row: {
          created_at: string
          delivery_types: Database["public"]["Enums"]["delivery_type"][]
          id: string
          message: string
          meta_data: Json | null
          notification_type: Database["public"]["Enums"]["notification_type"]
          project_id: string | null
          team_id: string
        }
        Insert: {
          created_at?: string
          delivery_types: Database["public"]["Enums"]["delivery_type"][]
          id?: string
          message: string
          meta_data?: Json | null
          notification_type: Database["public"]["Enums"]["notification_type"]
          project_id?: string | null
          team_id: string
        }
        Update: {
          created_at?: string
          delivery_types?: Database["public"]["Enums"]["delivery_type"][]
          id?: string
          message?: string
          meta_data?: Json | null
          notification_type?: Database["public"]["Enums"]["notification_type"]
          project_id?: string | null
          team_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "team_notifications_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "team_notifications_team_id_fkey"
            columns: ["team_id"]
            isOneToOne: false
            referencedRelation: "teams"
            referencedColumns: ["id"]
          },
        ]
      }
      team_social_post_meters: {
        Row: {
          count: number
          day: number
          hour: number
          id: string
          minute: number
          month: number
          provider: Database["public"]["Enums"]["social_provider"]
          team_id: string
          year: number
        }
        Insert: {
          count: number
          day: number
          hour: number
          id?: string
          minute: number
          month: number
          provider: Database["public"]["Enums"]["social_provider"]
          team_id: string
          year: number
        }
        Update: {
          count?: number
          day?: number
          hour?: number
          id?: string
          minute?: number
          month?: number
          provider?: Database["public"]["Enums"]["social_provider"]
          team_id?: string
          year?: number
        }
        Relationships: [
          {
            foreignKeyName: "team_social_post_meters_team_id_fkey"
            columns: ["team_id"]
            isOneToOne: false
            referencedRelation: "teams"
            referencedColumns: ["id"]
          },
        ]
      }
      team_users: {
        Row: {
          created_at: string | null
          created_by: string | null
          team_id: string
          updated_at: string | null
          updated_by: string | null
          user_id: string
        }
        Insert: {
          created_at?: string | null
          created_by?: string | null
          team_id: string
          updated_at?: string | null
          updated_by?: string | null
          user_id: string
        }
        Update: {
          created_at?: string | null
          created_by?: string | null
          team_id?: string
          updated_at?: string | null
          updated_by?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "team_users_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "team_users_team_id_fkey"
            columns: ["team_id"]
            isOneToOne: false
            referencedRelation: "teams"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "team_users_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "team_users_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      teams: {
        Row: {
          billing_email: string | null
          created_at: string | null
          created_by: string | null
          id: string
          name: string
          stripe_customer_id: string | null
          updated_at: string | null
          updated_by: string | null
        }
        Insert: {
          billing_email?: string | null
          created_at?: string | null
          created_by?: string | null
          id?: string
          name: string
          stripe_customer_id?: string | null
          updated_at?: string | null
          updated_by?: string | null
        }
        Update: {
          billing_email?: string | null
          created_at?: string | null
          created_by?: string | null
          id?: string
          name?: string
          stripe_customer_id?: string | null
          updated_at?: string | null
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "teams_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "teams_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      test_social_provider_connections: {
        Row: {
          created_at: string | null
          created_by: string | null
          name: string | null
          social_provider_connection_id: string
        }
        Insert: {
          created_at?: string | null
          created_by?: string | null
          name?: string | null
          social_provider_connection_id: string
        }
        Update: {
          created_at?: string | null
          created_by?: string | null
          name?: string | null
          social_provider_connection_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "test_social_provider_connecti_social_provider_connection_i_fkey"
            columns: ["social_provider_connection_id"]
            isOneToOne: true
            referencedRelation: "social_provider_connections"
            referencedColumns: ["id"]
          },
        ]
      }
      users: {
        Row: {
          email: string
          first_name: string | null
          id: string
          last_name: string | null
        }
        Insert: {
          email: string
          first_name?: string | null
          id: string
          last_name?: string | null
        }
        Update: {
          email?: string
          first_name?: string | null
          id?: string
          last_name?: string | null
        }
        Relationships: []
      }
      webhook_events: {
        Row: {
          created_at: string | null
          data: Json
          id: string
          response: Json | null
          status: Database["public"]["Enums"]["webhook_event_status"]
          type: Database["public"]["Enums"]["webhook_event_type"]
          updated_at: string | null
          webhook_id: string
        }
        Insert: {
          created_at?: string | null
          data: Json
          id?: string
          response?: Json | null
          status: Database["public"]["Enums"]["webhook_event_status"]
          type: Database["public"]["Enums"]["webhook_event_type"]
          updated_at?: string | null
          webhook_id: string
        }
        Update: {
          created_at?: string | null
          data?: Json
          id?: string
          response?: Json | null
          status?: Database["public"]["Enums"]["webhook_event_status"]
          type?: Database["public"]["Enums"]["webhook_event_type"]
          updated_at?: string | null
          webhook_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "webhook_events_webhook_id_fkey"
            columns: ["webhook_id"]
            isOneToOne: false
            referencedRelation: "webhooks"
            referencedColumns: ["id"]
          },
        ]
      }
      webhook_subscribed_event_types: {
        Row: {
          id: string
          type: Database["public"]["Enums"]["webhook_event_type"]
          webhook_id: string
        }
        Insert: {
          id?: string
          type: Database["public"]["Enums"]["webhook_event_type"]
          webhook_id: string
        }
        Update: {
          id?: string
          type?: Database["public"]["Enums"]["webhook_event_type"]
          webhook_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "webhook_subscribed_event_types_webhook_id_fkey"
            columns: ["webhook_id"]
            isOneToOne: false
            referencedRelation: "webhooks"
            referencedColumns: ["id"]
          },
        ]
      }
      webhooks: {
        Row: {
          created_at: string | null
          id: string
          project_id: string
          secret_key: string
          updated_at: string | null
          url: string
        }
        Insert: {
          created_at?: string | null
          id?: string
          project_id: string
          secret_key: string
          updated_at?: string | null
          url: string
        }
        Update: {
          created_at?: string | null
          id?: string
          project_id?: string
          secret_key?: string
          updated_at?: string | null
          url?: string
        }
        Relationships: [
          {
            foreignKeyName: "webhooks_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      v_tiktok_verification_files: {
        Row: {
          bucket_id: string | null
          name: string | null
          project_id: string | null
        }
        Insert: {
          bucket_id?: string | null
          name?: string | null
          project_id?: never
        }
        Update: {
          bucket_id?: string | null
          name?: string | null
          project_id?: never
        }
        Relationships: []
      }
    }
    Functions: {
      delete_social_account: {
        Args: { p_id: string; p_project_id: string }
        Returns: {
          caption: string
          created_at: string
          external_id: string
          id: string
          post_at: string
          project_id: string
          status: Database["public"]["Enums"]["social_post_status"]
          updated_at: string
        }[]
      }
      get_quickstart_x_usage: {
        Args: { p_team_id: string }
        Returns: {
          backfilled_at: string
          end_at: string
          enforcement_enabled: boolean
          link_limit: number
          links_held: number
          links_used: number
          start_at: string
          total_held: number
          total_limit: number
          total_used: number
          window_id: number
        }[]
      }
      get_team_usage_windows_over_threshold: {
        Args: { threshold_percent: number }
        Returns: {
          count: number
          end_at: string
          limit: number
          start_at: string
          stripe_customer_id: string
          team_id: string
          team_name: string
        }[]
      }
      increment_team_social_post_meter: {
        Args: {
          p_day: number
          p_hour: number
          p_min: number
          p_month: number
          p_provider: Database["public"]["Enums"]["social_provider"]
          p_team_id: string
          p_year: number
        }
        Returns: undefined
      }
      increment_team_usage: {
        Args: {
          p_end_at: string
          p_limit: number
          p_start_at: string
          p_team_id: string
        }
        Returns: number
      }
      increment_team_usage_from_limit: {
        Args: {
          p_end_at: string
          p_limit_id: string
          p_start_at: string
          p_team_id: string
        }
        Returns: number
      }
      is_system_project: {
        Args: { project_id_param: string }
        Returns: boolean
      }
      is_team_member: { Args: { team_id: string }; Returns: boolean }
      nanoid: {
        Args: { alphabet?: string; prefix: string; size?: number }
        Returns: string
      }
      record_historical_quickstart_x_publication: {
        Args: {
          p_account_id: string
          p_final_text: string
          p_has_link: boolean
          p_post_id: string
          p_provider_post_id: string
          p_window_id: number
        }
        Returns: boolean
      }
      reserve_quickstart_x_publication: {
        Args: {
          p_account_id: string
          p_enforce: boolean
          p_final_text: string
          p_has_link: boolean
          p_owner: string
          p_post_id: string
        }
        Returns: Json
      }
      reserve_team_credit: {
        Args: {
          p_account_id: string
          p_has_link: boolean
          p_owner: string
          p_post_id: string
          p_slot: string
          p_team_id: string
        }
        Returns: number
      }
      sync_quickstart_x_window: {
        Args: {
          p_end_at: string
          p_link_limit?: number
          p_observed_at?: string
          p_start_at: string
          p_subscription_id: string
          p_team_id: string
          p_total_limit?: number
        }
        Returns: number
      }
      sync_quickstart_x_window_from_limit: {
        Args: {
          p_end_at: string
          p_limit_id: string
          p_observed_at?: string
          p_start_at: string
          p_subscription_id: string
          p_team_id: string
        }
        Returns: number
      }
      sync_team_entitlement: {
        Args: {
          p_end_at?: string
          p_limit_id?: string
          p_observed_at: string
          p_start_at?: string
          p_status: string
          p_subscription_id?: string
          p_team_id: string
        }
        Returns: boolean
      }
      transition_quickstart_x_publication: {
        Args: {
          p_id: number
          p_owner: string
          p_provider_post_id?: string
          p_result?: Json
          p_state: string
        }
        Returns: undefined
      }
      transition_team_credit: {
        Args: {
          p_id: number
          p_owner: string
          p_provider_post_id?: string
          p_status: string
        }
        Returns: undefined
      }
      user_has_post_access: { Args: { post_id: string }; Returns: boolean }
      user_has_post_result_access: {
        Args: { post_result_id: string }
        Returns: boolean
      }
      user_has_project_access: {
        Args: { project_id: string }
        Returns: boolean
      }
      user_has_webhook_access: {
        Args: { webhook_id: string }
        Returns: boolean
      }
    }
    Enums: {
      delivery_type: "email"
      notification_type: "usage_alert" | "general" | "subscription_alert"
      social_post_status:
        | "draft"
        | "scheduled"
        | "processing"
        | "posted"
        | "processed"
      social_provider:
        | "facebook"
        | "instagram"
        | "x"
        | "tiktok"
        | "youtube"
        | "pinterest"
        | "linkedin"
        | "bluesky"
        | "threads"
        | "tiktok_business"
        | "instagram_w_facebook"
        | "x_oauth2"
      subscription_addon: "managed_system_credentials"
      webhook_event_status: "pending" | "processing" | "completed" | "failed"
      webhook_event_type:
        | "social.post.created"
        | "social.post.updated"
        | "social.post.deleted"
        | "social.post.result.created"
        | "social.account.created"
        | "social.account.updated"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  cms: {
    Enums: {},
  },
  graphql_public: {
    Enums: {},
  },
  public: {
    Enums: {
      delivery_type: ["email"],
      notification_type: ["usage_alert", "general", "subscription_alert"],
      social_post_status: [
        "draft",
        "scheduled",
        "processing",
        "posted",
        "processed",
      ],
      social_provider: [
        "facebook",
        "instagram",
        "x",
        "tiktok",
        "youtube",
        "pinterest",
        "linkedin",
        "bluesky",
        "threads",
        "tiktok_business",
        "instagram_w_facebook",
        "x_oauth2",
      ],
      subscription_addon: ["managed_system_credentials"],
      webhook_event_status: ["pending", "processing", "completed", "failed"],
      webhook_event_type: [
        "social.post.created",
        "social.post.updated",
        "social.post.deleted",
        "social.post.result.created",
        "social.account.created",
        "social.account.updated",
      ],
    },
  },
} as const
